from django.contrib import admin
from .models import Reminder, Task, TaskAssignment, TaskEvent, TaskUserPolicy


@admin.register(Task)
class TaskAdmin(admin.ModelAdmin):
    list_display = ['id', 'title', 'company', 'priority', 'source', 'is_closed', 'created_by', 'created_at']
    list_filter = ['priority', 'source', 'is_closed', 'company', 'created_at']
    search_fields = ['title', 'description', 'created_by__username']


@admin.register(Reminder)
class ReminderAdmin(admin.ModelAdmin):
    list_display = ['id', 'user', 'remind_at', 'sent_at', 'cancelled_at', 'created_at']
    list_filter = ['sent_at', 'cancelled_at', 'created_at']
    search_fields = ['user__username', 'note', 'title', 'message_text']


@admin.register(TaskAssignment)
class TaskAssignmentAdmin(admin.ModelAdmin):
    list_display = ['id', 'task', 'assignee', 'state', 'holder', 'round', 'revision', 'due_at']
    list_filter = ['state', 'holder', 'created_at']
    search_fields = ['task__title', 'assignee__username']


@admin.register(TaskEvent)
class TaskEventAdmin(admin.ModelAdmin):
    list_display = ['id', 'task', 'kind', 'actor', 'round', 'created_at']
    list_filter = ['kind', 'created_at']
    search_fields = ['task__title', 'text', 'actor__username']


@admin.register(TaskUserPolicy)
class TaskUserPolicyAdmin(admin.ModelAdmin):
    list_display = ['user', 'tasks_allowed', 'updated_by', 'updated_at']
    list_filter = ['tasks_allowed']
    search_fields = ['user__username']
