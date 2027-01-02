-- Review finding 4: rows expire 30 days after the server received them, not by the phone's
-- clock (a phone reset to an old date had its crashes removed at once).
ALTER TABLE events MODIFY TTL toDateTime(received_at) + INTERVAL 30 DAY
