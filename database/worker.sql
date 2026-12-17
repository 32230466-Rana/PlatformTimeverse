-- psql, trusted worker only. Each generated call commits independently.
SELECT format('SELECT tv.act(NULL,%L,''tick'')',id) FROM tv.bookings
WHERE (status='REQUESTED' AND acceptance_deadline<=clock_timestamp())
 OR (status='CONFIRMED' AND end_at<=clock_timestamp())
 OR (status='AWAITING_COMPLETION' AND report_deadline<=clock_timestamp())
ORDER BY id
\gexec
SELECT format('SELECT tv.sweep(%L)',id) FROM tv.wish_requests
WHERE (status='FUNDRAISING' AND fundraising_deadline<=clock_timestamp())
 OR (status IN ('FUNDED','IN_USE') AND (booking_deadline<=clock_timestamp() OR tv.spent(id)>=target_minutes))
ORDER BY id
\gexec
