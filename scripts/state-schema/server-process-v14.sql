CREATE TABLE schedules_v14 (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 60),
        prompt TEXT NOT NULL CHECK(length(prompt) BETWEEN 1 AND 4000),
        cadence_kind TEXT NOT NULL CHECK(cadence_kind IN ('once', 'daily', 'weekly', 'interval', 'webhook', 'cron')),
        local_date TEXT,
        local_time TEXT,
        weekdays TEXT,
        interval_minutes INTEGER,
        cron_expression TEXT,
        timezone TEXT NOT NULL,
        delivery_channel TEXT NOT NULL DEFAULT 'telegram' CHECK(delivery_channel IN ('telegram', 'discord', 'web')),
        webhook_token TEXT,
        enabled INTEGER NOT NULL CHECK(enabled IN (0, 1)),
        next_run_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        CHECK ((enabled = 0 AND next_run_at IS NULL) OR (enabled = 1 AND (next_run_at IS NOT NULL OR cadence_kind = 'webhook'))),
        CHECK ((cadence_kind = 'once' AND local_date IS NOT NULL AND local_time IS NOT NULL AND weekdays IS NULL AND interval_minutes IS NULL AND cron_expression IS NULL)
          OR (cadence_kind = 'daily' AND local_date IS NULL AND local_time IS NOT NULL AND weekdays IS NULL AND interval_minutes IS NULL AND cron_expression IS NULL)
          OR (cadence_kind = 'weekly' AND local_date IS NULL AND local_time IS NOT NULL AND weekdays IS NOT NULL AND interval_minutes IS NULL AND cron_expression IS NULL)
          OR (cadence_kind = 'webhook' AND local_date IS NULL AND local_time IS NULL AND weekdays IS NULL AND interval_minutes IS NULL AND cron_expression IS NULL)
          OR (cadence_kind = 'interval' AND local_date IS NULL AND local_time IS NULL AND weekdays IS NULL AND interval_minutes IS NOT NULL AND interval_minutes >= 15 AND cron_expression IS NULL)
          OR (cadence_kind = 'cron' AND cron_expression IS NOT NULL AND local_date IS NULL AND local_time IS NULL AND weekdays IS NULL AND interval_minutes IS NULL))
      );
INSERT INTO schedules_v14 (id, agent_id, name, prompt, cadence_kind, local_date, local_time, weekdays,
  interval_minutes, cron_expression, timezone, delivery_channel, webhook_token, enabled, next_run_at, created_at, updated_at)
SELECT id, agent_id, name, prompt, cadence_kind, local_date, local_time, weekdays,
  interval_minutes, cron_expression, timezone, delivery_channel, webhook_token, enabled, next_run_at, created_at, updated_at FROM schedules;
DROP TABLE schedules;
ALTER TABLE schedules_v14 RENAME TO schedules;
CREATE INDEX schedules_due ON schedules (enabled, next_run_at);
CREATE INDEX schedules_agent ON schedules (agent_id);

CREATE TEMP TABLE tasks_sequence_v14 AS SELECT seq FROM sqlite_sequence WHERE name = 'tasks';
CREATE TABLE tasks_v14 (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      agent_id TEXT NOT NULL,
      platform TEXT NOT NULL DEFAULT 'telegram' CHECK(platform IN ('telegram', 'discord', 'web', 'delegated')),
      bot_id INTEGER,
      chat_id INTEGER,
      discord_bot_id TEXT,
      discord_owner_id TEXT,
      discord_channel_id TEXT,
      discord_message_id TEXT,
      discord_attachment TEXT,
      web_request_id TEXT,
      prompt TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('queued', 'running', 'completed', 'failed', 'interrupted', 'cancelled')),
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      started_at INTEGER,
      update_id INTEGER,
      telegram_document TEXT,
      telegram_document_id INTEGER,
      reply_document_id INTEGER,
      attachment_saved INTEGER NOT NULL DEFAULT 0,
      schedule_id TEXT,
      schedule_name TEXT,
      scheduled_for INTEGER,
      schedule_trigger TEXT CHECK(schedule_trigger IN ('schedule', 'webhook')),
      host_task_id TEXT,
      delegation_id TEXT,
      parent_task_id TEXT,
      source_agent_id TEXT,
      CHECK ((schedule_id IS NULL AND scheduled_for IS NULL) OR
        (schedule_id IS NOT NULL AND scheduled_for IS NOT NULL AND platform IN ('telegram', 'discord', 'web'))),
      CHECK ((platform = 'telegram' AND bot_id IS NOT NULL AND chat_id IS NOT NULL AND discord_bot_id IS NULL AND discord_owner_id IS NULL AND discord_channel_id IS NULL AND discord_message_id IS NULL)
        OR (platform = 'discord' AND bot_id IS NULL AND chat_id IS NULL AND update_id IS NULL AND discord_bot_id IS NOT NULL AND discord_owner_id IS NOT NULL AND discord_channel_id IS NOT NULL AND ((schedule_id IS NULL AND discord_message_id IS NOT NULL) OR (schedule_id IS NOT NULL AND discord_message_id IS NULL)))
        OR (platform = 'web' AND bot_id IS NULL AND chat_id IS NULL AND update_id IS NULL AND discord_bot_id IS NULL AND discord_owner_id IS NULL AND discord_channel_id IS NULL AND discord_message_id IS NULL AND ((schedule_id IS NULL AND web_request_id IS NOT NULL) OR (schedule_id IS NOT NULL AND web_request_id IS NULL)))
        OR (platform = 'delegated' AND bot_id IS NULL AND chat_id IS NULL AND update_id IS NULL AND discord_bot_id IS NULL AND discord_owner_id IS NULL AND discord_channel_id IS NULL AND discord_message_id IS NULL)),
      CHECK ((platform = 'delegated' AND delegation_id IS NOT NULL AND parent_task_id IS NOT NULL AND source_agent_id IS NOT NULL AND source_agent_id != agent_id AND parent_task_id != id AND schedule_id IS NULL AND schedule_name IS NULL AND scheduled_for IS NULL)
        OR (platform != 'delegated' AND delegation_id IS NULL AND parent_task_id IS NULL AND source_agent_id IS NULL))
    );
INSERT INTO tasks_v14 (seq, id, agent_id, platform, bot_id, chat_id, discord_bot_id, discord_owner_id, discord_channel_id, discord_message_id, discord_attachment, web_request_id, prompt, status, created_at, updated_at, started_at, update_id, telegram_document, telegram_document_id, reply_document_id, attachment_saved, schedule_id, schedule_name, scheduled_for, schedule_trigger, host_task_id, delegation_id, parent_task_id, source_agent_id) SELECT seq, id, agent_id, platform, bot_id, chat_id, discord_bot_id, discord_owner_id, discord_channel_id, discord_message_id, discord_attachment, web_request_id, prompt, status, created_at, updated_at, started_at, update_id, telegram_document, telegram_document_id, reply_document_id, attachment_saved, schedule_id, schedule_name, scheduled_for, schedule_trigger, host_task_id, delegation_id, parent_task_id, source_agent_id FROM tasks;
DROP TABLE tasks;
ALTER TABLE tasks_v14 RENAME TO tasks;
CREATE INDEX IF NOT EXISTS tasks_agent_queue ON tasks (agent_id, status, seq);
CREATE INDEX IF NOT EXISTS tasks_schedule_outcomes ON tasks (agent_id, schedule_id, status, seq) WHERE schedule_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS tasks_telegram_document ON tasks (agent_id, bot_id, chat_id, telegram_document_id) WHERE telegram_document_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS tasks_delegation ON tasks (delegation_id) WHERE delegation_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS tasks_host_identity ON tasks (agent_id, host_task_id) WHERE host_task_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS tasks_update ON tasks (bot_id, update_id) WHERE update_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS tasks_discord_message ON tasks (discord_bot_id, discord_message_id) WHERE platform = 'discord';
CREATE UNIQUE INDEX IF NOT EXISTS tasks_schedule_occurrence ON tasks (schedule_id, scheduled_for) WHERE schedule_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS tasks_agent_history ON tasks (agent_id, updated_at, seq) WHERE status NOT IN ('queued', 'running');
CREATE INDEX tasks_usage ON tasks(agent_id, started_at) WHERE host_task_id IS NOT NULL;
UPDATE sqlite_sequence SET seq = max(seq, (SELECT coalesce(max(seq), 0) FROM tasks_sequence_v14)) WHERE name = 'tasks';
DROP TABLE tasks_sequence_v14;
