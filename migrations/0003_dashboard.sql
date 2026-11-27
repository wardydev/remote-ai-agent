CREATE TABLE IF NOT EXISTS raa_registry_changes (
  id CHAR(36) PRIMARY KEY, actor_id VARCHAR(20) NOT NULL, agent_id VARCHAR(64) NOT NULL,
  project_id VARCHAR(64) NOT NULL, script_id VARCHAR(64) NOT NULL,
  request_json JSON NOT NULL, status VARCHAR(16) NOT NULL DEFAULT 'pending', result_json JSON,
  created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL,
  INDEX registry_agent_status(agent_id,status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
