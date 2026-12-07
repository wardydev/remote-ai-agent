CREATE TABLE IF NOT EXISTS raa_workspace_operations (
 id CHAR(36) PRIMARY KEY,
 actor_id VARCHAR(20) NOT NULL,
 agent_id VARCHAR(64) NOT NULL,
 action VARCHAR(40) NOT NULL,
 status VARCHAR(32) NOT NULL,
 result_code VARCHAR(80) NULL,
 created_at BIGINT NOT NULL,
 updated_at BIGINT NOT NULL,
 INDEX workspace_actor (actor_id,agent_id,created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS raa_backend_connections (
 actor_id VARCHAR(20) NOT NULL,
 agent_id VARCHAR(64) NOT NULL,
 project_id VARCHAR(64) NOT NULL,
 connection_id VARCHAR(64) NOT NULL,
 name VARCHAR(80) NOT NULL,
 origin VARCHAR(300) NOT NULL,
 credential_id VARCHAR(64) NOT NULL,
 expires_at BIGINT NOT NULL,
 updated_at BIGINT NOT NULL,
 PRIMARY KEY (actor_id,agent_id,project_id,connection_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
