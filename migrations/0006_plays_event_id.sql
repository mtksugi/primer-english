-- Add optional client-generated event_id to plays so retried or keepalive
-- playback reports are applied at most once (idempotent play_count & seconds).
ALTER TABLE plays ADD COLUMN event_id TEXT;
CREATE UNIQUE INDEX plays_event_id ON plays(event_id) WHERE event_id IS NOT NULL;
