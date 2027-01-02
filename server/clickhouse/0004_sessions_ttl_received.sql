-- Review finding 4: sessions expire by receive time too (see 0003).
ALTER TABLE sessions MODIFY TTL toDateTime(received_at) + INTERVAL 30 DAY
