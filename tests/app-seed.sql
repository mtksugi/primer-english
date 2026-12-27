-- One episode per Playwright project, because the projects share this database
-- and run at the same time. The titles end with the project name.
INSERT INTO shows(id, feed_url, title, updated_at)
VALUES ('e2e', 'https://podcast.example/feed.xml', 'Fictional Stories', 0);
INSERT INTO episodes(id, show_id, guid, title, description, published, duration, audio_url)
VALUES
  ('e2e-desktop', 'e2e', 'desktop', 'A quiet harbor on Desktop Chrome', 'A fictional walk.', '2026-11-20T00:00:00.000Z', 6, 'https://podcast.example/harbor.wav'),
  ('e2e-iphone', 'e2e', 'iphone', 'A quiet harbor on iPhone Safari', 'A fictional walk.', '2026-11-20T00:00:00.000Z', 6, 'https://podcast.example/harbor.wav');
