"""
نشانی‌های بارگذاری ادامه‌پذیر (طرح حسابداری آفلاین‌محور، بند ۳.۲، گام ۵-الف):

- `POST /api/uploads/` با `upload_id` (ساخت کلاینت)، `name`، `size`، `sha256` ⇒ ۲۰۱ تازه یا ۲۰۰ همان ردیف قبلی؛
- `PATCH /api/uploads/<upload_id>/` بدنهٔ خام تکه با `Content-Range: bytes a-b/total` ⇒ وضعیت تازه؛
  تکهٔ نه‌پشت‌سرِ دریافتی ⇒ ۴۱۶ با `received_bytes` تا کلاینت از همان‌جا ادامه دهد؛
- `GET /api/uploads/<upload_id>/` ⇒ تا کجا رسیده است.
فقط مالک و فقط در شرکت فعال درخواست؛ شناسهٔ کاربر یا شرکت دیگر ⇒ ۴۰۴.
"""
from rest_framework import parsers, permissions, status
from rest_framework.response import Response
from rest_framework.views import APIView

from .staged import (CHUNK_MAX_BYTES, StagedUploadError, append_chunk, create_staged, owned_queryset,
                     parse_upload_id, serialize)


class RawChunkParser(parsers.BaseParser):
    """بدنهٔ خام یک تکه؛ بیش از سقف تکه خوانده نمی‌شود."""
    media_type = 'application/octet-stream'

    def parse(self, stream, media_type=None, parser_context=None):
        if stream is None:
            return b''
        return stream.read(CHUNK_MAX_BYTES + 1)


def _error(exc):
    return Response(exc.body, status=exc.status)


class StagedUploadCreateView(APIView):
    permission_classes = [permissions.IsAuthenticated]
    parser_classes = [parsers.JSONParser, parsers.FormParser]

    def post(self, request):
        try:
            obj, created = create_staged(request, request.data)
        except StagedUploadError as exc:
            return _error(exc)
        return Response(serialize(obj), status=status.HTTP_201_CREATED if created else status.HTTP_200_OK)


class StagedUploadDetailView(APIView):
    permission_classes = [permissions.IsAuthenticated]
    parser_classes = [RawChunkParser]

    def _not_found(self):
        return Response({'detail': 'بارگذاری پیدا نشد.', 'code': 'upload_not_found'}, status=status.HTTP_404_NOT_FOUND)

    def get(self, request, upload_id):
        uid = parse_upload_id(upload_id)
        obj = owned_queryset(request).filter(upload_id=uid).first() if uid else None
        if obj is None:
            return self._not_found()
        return Response(serialize(obj))

    def patch(self, request, upload_id):
        uid = parse_upload_id(upload_id)
        if uid is None:
            return self._not_found()
        chunk = request.data if isinstance(request.data, (bytes, bytearray)) else b''
        try:
            obj = append_chunk(request, uid, request.META.get('HTTP_CONTENT_RANGE'), bytes(chunk))
        except StagedUploadError as exc:
            return _error(exc)
        return Response(serialize(obj))
