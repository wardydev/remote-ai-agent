CREATE TABLE IF NOT EXISTS raa_codex_auth_state (
 agent_id VARCHAR(64) PRIMARY KEY, auth_generation CHAR(36), status VARCHAR(24) NOT NULL DEFAULT 'unknown', readiness VARCHAR(24) NOT NULL DEFAULT 'unchecked',
 account_masked VARCHAR(128), account_fingerprint CHAR(64), plan_type VARCHAR(32), checked_at BIGINT, state_json JSON,
 active_operation_id CHAR(36), last_observed_at BIGINT NOT NULL DEFAULT 0, updated_at BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE IF NOT EXISTS raa_codex_auth_operations (
 id CHAR(36) PRIMARY KEY, agent_id VARCHAR(64) NOT NULL, actor_id VARCHAR(20) NOT NULL, action VARCHAR(16) NOT NULL,
 status VARCHAR(24) NOT NULL, expires_at BIGINT NOT NULL, sequence BIGINT NOT NULL DEFAULT 0, code VARCHAR(40),
 before_fingerprint CHAR(64), after_fingerprint CHAR(64), result_json JSON, cancel_requested BOOLEAN NOT NULL DEFAULT FALSE,
 created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL, finished_at BIGINT,
 INDEX codex_auth_agent(agent_id,created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
ALTER TABLE raa_audit_logs ADD COLUMN codex_auth_operation_id CHAR(36) NULL;
