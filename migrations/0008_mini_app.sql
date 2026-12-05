CREATE TABLE IF NOT EXISTS raa_mini_sessions (
  id CHAR(36) PRIMARY KEY,
  actor_id VARCHAR(20) NOT NULL,
  agent_id VARCHAR(64) NOT NULL,
  project_id VARCHAR(64) NOT NULL,
  cursor_sequence BIGINT NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  INDEX mini_owner (actor_id,agent_id,updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS raa_mini_packets (
  session_id CHAR(36) NOT NULL,
  sequence BIGINT NOT NULL,
  event_id CHAR(36) NOT NULL,
  encrypted_body MEDIUMTEXT NOT NULL,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (session_id,sequence),
  INDEX mini_event (session_id,event_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS raa_mini_commands (
  id CHAR(36) PRIMARY KEY,
  session_id CHAR(36) NOT NULL,
  fingerprint CHAR(64) NOT NULL,
  action VARCHAR(32) NOT NULL,
  status VARCHAR(24) NOT NULL,
  created_at BIGINT NOT NULL,
  INDEX mini_command_session (session_id,created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS raa_mini_artifacts (
  id CHAR(36) PRIMARY KEY,
  session_id CHAR(36) NOT NULL,
  sha256 CHAR(64) NOT NULL,
  name VARCHAR(120) NOT NULL,
  mime VARCHAR(32) NOT NULL,
  bytes INT NOT NULL,
  expires_at BIGINT NOT NULL,
  UNIQUE KEY mini_artifact_hash (session_id,sha256)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
