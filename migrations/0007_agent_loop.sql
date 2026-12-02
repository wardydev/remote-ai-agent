CREATE TABLE IF NOT EXISTS raa_agent_runs (
 id CHAR(36) PRIMARY KEY, actor_id VARCHAR(20) NOT NULL, agent_id VARCHAR(64) NOT NULL, project_id VARCHAR(64) NOT NULL,
 request_key VARCHAR(160) NOT NULL UNIQUE, status VARCHAR(24) NOT NULL, answer TEXT, pending_task_id CHAR(36),
 created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL,
 INDEX agent_run_scope(actor_id,agent_id,project_id,created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE IF NOT EXISTS raa_agent_steps (
 run_id CHAR(36) NOT NULL, step_number INT NOT NULL, tool_name VARCHAR(40) NOT NULL, status VARCHAR(24) NOT NULL,
 arguments_json JSON NOT NULL, result_json JSON, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL,
 PRIMARY KEY(run_id,step_number)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
