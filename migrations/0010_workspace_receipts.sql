CREATE TABLE IF NOT EXISTS raa_workspace_receipts (
 id CHAR(36) PRIMARY KEY,
 actor_id VARCHAR(20) NOT NULL,
 agent_id VARCHAR(64) NOT NULL,
 fingerprint CHAR(64) NOT NULL,
 status VARCHAR(32) NOT NULL,
 stage VARCHAR(40) NOT NULL,
 result_json JSON NULL,
 updated_at BIGINT NOT NULL,
 INDEX workspace_receipt_actor (actor_id,updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
