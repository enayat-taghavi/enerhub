from django.urls import path

from .views import (
    TaskAccessView,
    TaskActionView,
    TaskAssignableUsersView,
    TaskAssignmentActionView,
    TaskCountsView,
    TaskDetailView,
    TaskListCreateView,
    TaskMessageFileDownloadView,
    TaskMessagePreviewView,
    TaskUserPolicyView,
)

urlpatterns = [
    path('', TaskListCreateView.as_view(), name='task-list-create'),
    path('counts/', TaskCountsView.as_view(), name='task-counts'),
    path('assignable-users/', TaskAssignableUsersView.as_view(), name='task-assignable-users'),
    path('access/', TaskAccessView.as_view(), name='task-access'),
    path('message-preview/<int:message_id>/', TaskMessagePreviewView.as_view(), name='task-message-preview'),
    path('policies/<int:user_id>/', TaskUserPolicyView.as_view(), name='task-user-policy'),
    path('<int:pk>/', TaskDetailView.as_view(), name='task-detail'),
    path('<int:pk>/action/', TaskActionView.as_view(), name='task-action'),
    path('<int:pk>/assignments/<int:aid>/action/', TaskAssignmentActionView.as_view(), name='task-assignment-action'),
    path('<int:pk>/message-files/<int:fid>/download/', TaskMessageFileDownloadView.as_view(), name='task-message-file-download'),
]
