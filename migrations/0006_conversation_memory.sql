CREATE TABLE IF NOT EXISTS raa_dialogue_state (
 actor_id VARCHAR(20) NOT NULL, agent_id VARCHAR(64) NOT NULL, project_id VARCHAR(64) NOT NULL,
 version BIGINT NOT NULL DEFAULT 0, state_json JSON NOT NULL, updated_at BIGINT NOT NULL,
 PRIMARY KEY(actor_id,agent_id,project_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE IF NOT EXISTS raa_dialogue_messages (
 id CHAR(36) PRIMARY KEY, actor_id VARCHAR(20) NOT NULL, agent_id VARCHAR(64) NOT NULL, project_id VARCHAR(64) NOT NULL,
 event_key VARCHAR(180) NOT NULL, role VARCHAR(12) NOT NULL, body TEXT NOT NULL, sequence BIGINT NOT NULL, created_at BIGINT NOT NULL,
 UNIQUE KEY dialogue_event(actor_id,agent_id,project_id,event_key),
 INDEX dialogue_order(actor_id,agent_id,project_id,sequence),
 INDEX dialogue_scope(actor_id,agent_id,project_id,created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
