ALTER TABLE raa_codex_auth_operations ADD COLUMN transfer_json JSON NULL;
CREATE TABLE IF NOT EXISTS raa_codex_auth_groups (
 id CHAR(36) PRIMARY KEY, actor_id VARCHAR(20) NOT NULL, status VARCHAR(24) NOT NULL,
 record_json JSON NOT NULL, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL,
 INDEX codex_auth_groups_actor(actor_id,created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
