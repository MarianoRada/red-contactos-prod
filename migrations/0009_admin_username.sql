ALTER TABLE admin_users ADD COLUMN username TEXT COLLATE NOCASE;

CREATE UNIQUE INDEX IF NOT EXISTS idx_admin_users_username
ON admin_users(username)
WHERE username IS NOT NULL;
