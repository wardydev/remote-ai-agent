CREATE TABLE IF NOT EXISTS raa_mini_logins (
  token_hash CHAR(64) PRIMARY KEY,
  actor_id VARCHAR(20) NOT NULL,
  expires_at BIGINT NOT NULL,
  created_at BIGINT NOT NULL,
  INDEX mini_login_expiry (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS raa_mini_deletions (
  id CHAR(36) PRIMARY KEY,
  session_id CHAR(36) NOT NULL,
  actor_id VARCHAR(20) NOT NULL,
  agent_id VARCHAR(64) NOT NULL,
  project_id VARCHAR(64) NOT NULL,
  status VARCHAR(24) NOT NULL,
  sequence BIGINT NOT NULL DEFAULT 0,
  artifacts_json TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  INDEX mini_delete_session (session_id,actor_id,created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

ALTER TABLE raa_mini_sessions ADD COLUMN terminal_status VARCHAR(24) NOT NULL DEFAULT 'unknown';
ALTER TABLE raa_mini_sessions ADD COLUMN terminal_sequence BIGINT NOT NULL DEFAULT 0;
