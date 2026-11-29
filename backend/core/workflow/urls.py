"""مسیرهای API گردش کار (۲.۳-ب)، زیر api/workflow/."""
from django.urls import path

from . import views

urlpatterns = [
    path('tasks/', views.MyTasksView.as_view(), name='workflow-tasks'),
    path('tasks/count/', views.MyTasksCountView.as_view(), name='workflow-tasks-count'),
    path('tasks/unassigned/', views.UnassignedTasksView.as_view(), name='workflow-tasks-unassigned'),
    path('tasks/<int:task_id>/action/', views.TaskActionView.as_view(), name='workflow-task-action'),
    path('tasks/<int:task_id>/delete-document/', views.TaskDeleteDocumentView.as_view(),
         name='workflow-task-delete-document'),
    path('tasks/<int:task_id>/read/', views.TaskReadView.as_view(), name='workflow-task-read'),
    path('instances/<int:instance_id>/refer/', views.InstanceReferView.as_view(), name='workflow-instance-refer'),
    path('instances/<int:instance_id>/referrals/', views.InstanceReferralsView.as_view(),
         name='workflow-instance-referrals'),
    path('instances/<int:instance_id>/cancel/', views.InstanceCancelView.as_view(), name='workflow-instance-cancel'),
    path('history/', views.HistoryView.as_view(), name='workflow-history'),
    path('definitions/', views.DefinitionsView.as_view(), name='workflow-definitions'),
    path('thresholds/', views.ThresholdListView.as_view(), name='workflow-thresholds'),
    path('thresholds/<int:threshold_id>/', views.ThresholdDetailView.as_view(), name='workflow-threshold-detail'),
    path('settings/<int:company_id>/', views.CompanySettingsView.as_view(), name='workflow-company-settings'),
    path('company-policies/<int:company_id>/', views.CompanyPolicyView.as_view(), name='workflow-company-policy'),
    path('company-policies/<int:company_id>/preview/', views.CompanyPolicyPreviewView.as_view(),
         name='workflow-company-policy-preview'),
    path('company-policies/<int:company_id>/<str:workflow_key>/', views.WorkflowPolicyView.as_view(),
         name='workflow-policy-detail'),
    path('substitutes/', views.SubstituteListView.as_view(), name='workflow-substitutes'),
    path('substitutes/candidates/', views.SubstituteCandidatesView.as_view(), name='workflow-substitute-candidates'),
    path('substitutes/<int:substitute_id>/', views.SubstituteDetailView.as_view(), name='workflow-substitute-detail'),
]
