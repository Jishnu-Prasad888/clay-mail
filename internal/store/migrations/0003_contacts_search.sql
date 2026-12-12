-- Contacts belong to an account, so they go away with it. Rebuilt from the
-- cached mail, without spam, trash and drafts.
DROP TABLE contacts;
CREATE TABLE contacts (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  score INTEGER NOT NULL DEFAULT 0,
  last_seen INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (account_id, email)
);
INSERT INTO contacts(account_id, email, name, score, last_seen)
SELECT account_id, lower(email), MAX(COALESCE(name, '')), SUM(score), MAX(seen) FROM (
  SELECT m.account_id, json_extract(m.summary_json, '$.from.email') email, json_extract(m.summary_json, '$.from.name') name, 1 score, m.internal_date seen
  FROM messages m
  WHERE NOT EXISTS (SELECT 1 FROM message_labels l WHERE l.account_id = m.account_id AND l.message_id = m.id AND l.label_id IN ('SPAM', 'TRASH', 'DRAFT', 'SENT'))
  UNION ALL
  SELECT m.account_id, json_extract(a.value, '$.email'), json_extract(a.value, '$.name'), 3, m.internal_date
  FROM messages m, json_each(m.summary_json, '$.to') a
  WHERE a.type = 'object'
    AND EXISTS (SELECT 1 FROM message_labels l WHERE l.account_id = m.account_id AND l.message_id = m.id AND l.label_id = 'SENT')
    AND NOT EXISTS (SELECT 1 FROM message_labels l WHERE l.account_id = m.account_id AND l.message_id = m.id AND l.label_id IN ('SPAM', 'TRASH', 'DRAFT'))
)
WHERE COALESCE(email, '') <> '' AND email NOT LIKE '%noreply%' AND email NOT LIKE '%no-reply%'
GROUP BY account_id, lower(email);

-- The searchable text of a message's content, kept when the content itself is
-- dropped from the cache. Filled for HTML-only mail by the Go side.
ALTER TABLE messages ADD COLUMN body_search TEXT NOT NULL DEFAULT '';
UPDATE messages SET body_search = lower(substr(body_text, 1, 20000)) WHERE body_loaded = 1;
