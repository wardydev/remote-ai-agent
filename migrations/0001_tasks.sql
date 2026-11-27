CREATE TABLE IF NOT EXISTS raa_agents (
  id VARCHAR(64) PRIMARY KEY, config_revision CHAR(64), registry_json JSON,
  last_seen_at BIGINT NOT NULL, created_at BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE IF NOT EXISTS raa_projects (
  agent_id VARCHAR(64) NOT NULL, id VARCHAR(64) NOT NULL, name VARCHAR(80) NOT NULL,
  config_revision CHAR(64) NOT NULL, PRIMARY KEY(agent_id,id),
  FOREIGN KEY(agent_id) REFERENCES raa_agents(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE IF NOT EXISTS raa_scripts (
  agent_id VARCHAR(64) NOT NULL, project_id VARCHAR(64) NOT NULL, id VARCHAR(64) NOT NULL,
  config_revision CHAR(64) NOT NULL, active BOOLEAN NOT NULL DEFAULT TRUE,
  PRIMARY KEY(agent_id,project_id,id), FOREIGN KEY(agent_id,project_id) REFERENCES raa_projects(agent_id,id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE IF NOT EXISTS raa_tasks (
  id CHAR(36) PRIMARY KEY, actor_id VARCHAR(20) NOT NULL, agent_id VARCHAR(64) NOT NULL,
  project_id VARCHAR(64) NOT NULL, script_id VARCHAR(64) NOT NULL, action VARCHAR(16) NOT NULL,
  payload_json JSON NOT NULL, status VARCHAR(24) NOT NULL, idempotency_key VARCHAR(160) NOT NULL UNIQUE,
  expires_at BIGINT NOT NULL, lease_until BIGINT, sequence INT NOT NULL DEFAULT 0, result_json JSON,
  created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL,
  notify_chat_id VARCHAR(24), notify_message_id BIGINT, notification_version BIGINT NOT NULL DEFAULT 1, notified_version BIGINT NOT NULL DEFAULT 1,
  INDEX task_queue(agent_id,status,expires_at), INDEX task_lease(status,lease_until),
  INDEX task_target(agent_id,project_id,script_id,status), INDEX task_actor(actor_id,created_at),
  FOREIGN KEY(agent_id) REFERENCES raa_agents(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE IF NOT EXISTS raa_task_events (
  event_id CHAR(36) PRIMARY KEY, task_id CHAR(36) NOT NULL, sequence INT NOT NULL,
  status VARCHAR(24) NOT NULL, payload_json JSON NOT NULL, created_at BIGINT NOT NULL,
  UNIQUE KEY task_sequence(task_id,sequence), FOREIGN KEY(task_id) REFERENCES raa_tasks(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE IF NOT EXISTS raa_approvals (
  id CHAR(36) PRIMARY KEY, task_id CHAR(36) NOT NULL UNIQUE, actor_id VARCHAR(20) NOT NULL,
  payload_hash CHAR(64) NOT NULL, status VARCHAR(16) NOT NULL, expires_at BIGINT NOT NULL, consumed_at BIGINT,
  FOREIGN KEY(task_id) REFERENCES raa_tasks(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE IF NOT EXISTS raa_audit_logs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY, actor_id VARCHAR(20), task_id CHAR(36),
  action VARCHAR(40) NOT NULL, outcome VARCHAR(40) NOT NULL, created_at BIGINT NOT NULL,
  INDEX audit_time(created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
