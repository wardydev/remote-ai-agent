CREATE TABLE IF NOT EXISTS raa_voice_messages (
 id CHAR(36) PRIMARY KEY, telegram_update_id BIGINT NOT NULL UNIQUE,
 actor_id VARCHAR(20) NOT NULL, agent_id VARCHAR(64) NOT NULL, chat_id VARCHAR(24) NOT NULL,
 telegram_message_id BIGINT NOT NULL, duration_seconds INT NOT NULL, byte_length INT,
 status VARCHAR(24) NOT NULL, transcript TEXT, code VARCHAR(40), task_id CHAR(36),
 model VARCHAR(200), created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL,
 INDEX voice_actor_time(actor_id,created_at), INDEX voice_task(task_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
ALTER TABLE raa_ai_usage ADD COLUMN audio_seconds DECIMAL(10,3) NULL;
ALTER TABLE raa_ai_usage ADD COLUMN voice_message_id CHAR(36) NULL;
INSERT INTO raa_audit_logs(actor_id,task_id,action,outcome,created_at)
 SELECT actor_id,id,'script.policy-upgrade','cancelled-old-approval',UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3))*1000
 FROM raa_tasks WHERE status='awaiting_approval' AND action IN ('start','stop','restart');
UPDATE raa_approvals a JOIN raa_tasks t ON t.id=a.task_id
 SET a.status='cancelled',a.consumed_at=UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3))*1000
 WHERE t.status='awaiting_approval' AND t.action IN ('start','stop','restart') AND a.status='pending';
UPDATE raa_tasks SET status='cancelled',updated_at=UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3))*1000,
 notification_version=notification_version+1
 WHERE status='awaiting_approval' AND action IN ('start','stop','restart');
