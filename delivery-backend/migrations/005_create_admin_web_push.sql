-- Browser subscriptions and a transactional completion outbox. VAPID private keys stay server-side.
CREATE TABLE IF NOT EXISTS web_push_keys (
  id TINYINT UNSIGNED NOT NULL,
  public_key VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  private_key VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id)
) ENGINE=InnoDB;

SET @web_push_user_type = (SELECT column_type FROM information_schema.columns
  WHERE table_schema = DATABASE() AND table_name = 'users' AND column_name = 'id');
SET @web_push_subscription_sql = CONCAT(
  'CREATE TABLE IF NOT EXISTS web_push_subscriptions (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    user_id ', @web_push_user_type, ' NOT NULL,
    endpoint_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    endpoint VARCHAR(2048) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    p256dh VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    auth_key VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    revision INT UNSIGNED NOT NULL DEFAULT 1,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id), UNIQUE KEY uq_web_push_endpoint (endpoint_hash),
    KEY idx_web_push_user (user_id),
    CONSTRAINT fk_web_push_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
  ) ENGINE=InnoDB'
);
PREPARE web_push_subscription_statement FROM @web_push_subscription_sql;
EXECUTE web_push_subscription_statement;
DEALLOCATE PREPARE web_push_subscription_statement;

CREATE TABLE IF NOT EXISTS web_push_jobs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  subscription_id BIGINT UNSIGNED NOT NULL,
  subscription_revision INT UNSIGNED NOT NULL,
  event_key VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  payload JSON NOT NULL,
  state ENUM('pending', 'accepted', 'failed') NOT NULL DEFAULT 'pending',
  attempts INT UNSIGNED NOT NULL DEFAULT 0,
  available_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  locked_until DATETIME NULL,
  lease_id CHAR(36) NULL,
  last_error VARCHAR(100) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id), UNIQUE KEY uq_web_push_delivery (subscription_id, event_key),
  KEY idx_web_push_jobs_ready (state, available_at, locked_until),
  KEY idx_web_push_jobs_retention (created_at),
  CONSTRAINT fk_web_push_job_subscription FOREIGN KEY (subscription_id) REFERENCES web_push_subscriptions (id) ON DELETE CASCADE
) ENGINE=InnoDB;
