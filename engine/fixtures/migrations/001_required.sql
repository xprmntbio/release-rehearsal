ALTER TABLE bookings ADD COLUMN delivery_method text;
UPDATE bookings SET delivery_method = 'pickup';
ALTER TABLE bookings ALTER COLUMN delivery_method SET NOT NULL;
