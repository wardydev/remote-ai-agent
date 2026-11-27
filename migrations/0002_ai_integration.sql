ALTER TABLE raa_tasks ADD COLUMN cancel_requested BOOLEAN NOT NULL DEFAULT FALSE;
CREATE TABLE IF NOT EXISTS raa_conversations (
  actor_id VARCHAR(20) NOT NULL, agent_id VARCHAR(64) NOT NULL, project_id VARCHAR(64) NOT NULL,
  updated_at BIGINT NOT NULL, PRIMARY KEY(actor_id,agent_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE IF NOT EXISTS raa_ai_usage (
  id CHAR(36) PRIMARY KEY, actor_id VARCHAR(20) NOT NULL, provider VARCHAR(24) NOT NULL,
  model VARCHAR(200) NOT NULL, prompt_tokens INT, completion_tokens INT, estimated_cost DECIMAL(18,10),
  outcome VARCHAR(32) NOT NULL, created_at BIGINT NOT NULL, INDEX ai_actor_time(actor_id,created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
