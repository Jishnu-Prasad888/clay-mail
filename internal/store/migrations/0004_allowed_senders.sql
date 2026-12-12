-- Senders whose mail may load images from the web and run its scripts. Not tied
-- to an account, so the choice outlives removing and adding one.
CREATE TABLE allowed_senders (
  email TEXT PRIMARY KEY,
  added_at TEXT NOT NULL
);
