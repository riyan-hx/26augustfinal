-- WhatsApp outbox and calendar jobs: what gets queued, for whom, and when.
begin;
select plan(23);

select tests.make_practice('anitha@test.lumid', 'anitha') as a \gset
select id as st from public.session_types where psychologist_id = :'a' \gset
update public.psychologists set whatsapp_number = '+919800000001' where id = :'a';

-- phone numbers
select is(private.normalize_phone('98765 43210'), '+919876543210', '10-digit Indian mobile becomes +91');
select is(private.normalize_phone('+44 7700 900123'), '+447700900123', 'international number kept');
select is(private.normalize_phone('12345'), null, 'garbage is rejected');

-- An online checkout hold (10 minutes) is not a booking yet: nothing is sent.
select tests.as_service();
select public.create_booking_hold('anitha', :'st', tests.ist(3, '10:00'), 'Divya', 'divya@example.com', '98765 43210', null, 'h')
  ->> 'booking_id' as h \gset
select is((select count(*) from public.notifications where booking_id = :'h')::int, 0, 'unpaid checkout hold sends nothing');
select is((select count(*) from public.calendar_jobs where booking_id = :'h')::int, 0, 'unpaid checkout hold makes no calendar event');

-- Payment confirms it: one message to each person and one calendar job.
insert into public.payments (psychologist_id, booking_id, razorpay_order_id, amount_paise) values (:'a', :'h', 'order_n1', 150000);
select public.confirm_payment('order_n1', 'pay_n1', 'upi', 0, 0);
select tests.as_postgres();
select is((select recipient from public.notifications where booking_id = :'h' and audience = 'patient' and kind = 'booking_confirmed'),
  '+919876543210', 'patient gets a confirmation on WhatsApp');
select is((select recipient from public.notifications where booking_id = :'h' and audience = 'practitioner' and kind = 'booking_confirmed'),
  '+919800000001', 'psychologist gets a confirmation on WhatsApp');
select is((select count(*) from public.calendar_jobs where booking_id = :'h' and action = 'upsert')::int, 1, 'calendar event queued');

-- Pay-at-session request counts as booked straight away.
select tests.as_anon();
select public.request_booking('anitha', :'st', tests.ist(4, '10:00'), 'Arjun', 'arjun@example.com', '+91 91234 56789', null,
  encode(extensions.digest('t1', 'sha256'), 'hex')) ->> 'booking_id' as r \gset
select tests.as_postgres();
select is((select count(*) from public.notifications where booking_id = :'r' and kind = 'booking_confirmed')::int, 2,
  'pay-at-session request notifies both');

-- Marking it paid later is not a second confirmation.
select tests.as_user(:'a');
select public.mark_booking_paid(:'r', 'upi');
select tests.as_postgres();
select is((select count(*) from public.notifications where booking_id = :'r' and kind = 'booking_confirmed')::int, 2,
  'marking paid does not resend');

-- Moving it: both hear about it and the event moves.
select tests.as_user(:'a');
select public.reschedule_booking(:'r', tests.ist(4, '15:00'), 'psychologist');
select tests.as_postgres();
select is((select count(*) from public.notifications where booking_id = :'r' and kind = 'booking_rescheduled')::int, 2,
  'reschedule notifies both');
select is((select count(*) from public.calendar_jobs where booking_id = :'r' and action = 'upsert')::int, 2, 'event is moved');

-- Cancelling: both hear about it, the event is removed, nothing else goes out.
select tests.as_user(:'a');
select public.transition_booking(:'r', 'cancelled', 'Unwell', 'psychologist');
select tests.as_postgres();
select is((select count(*) from public.notifications where booking_id = :'r' and kind = 'booking_cancelled')::int, 2,
  'cancellation notifies both');
select is((select count(*) from public.calendar_jobs where booking_id = :'r' and action = 'delete')::int, 1, 'event is removed');

-- STOP is respected; a psychologist who turned alerts off gets none.
insert into public.whatsapp_opt_outs (phone) values ('+919111111111');
update public.psychologists set notify_whatsapp = false where id = :'a';
select tests.as_anon();
select public.request_booking('anitha', :'st', tests.ist(5, '10:00'), 'Sneha', 'sneha@example.com', '9111111111', null,
  encode(extensions.digest('t2', 'sha256'), 'hex')) ->> 'booking_id' as s \gset
select tests.as_postgres();
select is((select count(*) from public.notifications where booking_id = :'s')::int, 0, 'opted-out patient and muted psychologist get nothing');
update public.psychologists set notify_whatsapp = true where id = :'a';

-- Reminders: 24 hours before for a booking made earlier, once only.
select tests.as_anon();
select public.request_booking('anitha', :'st', tests.ist(6, '10:00'), 'Rahul', 'rahul@example.com', '9222222222', null,
  encode(extensions.digest('t3', 'sha256'), 'hex')) ->> 'booking_id' as rm \gset
select tests.as_postgres();
-- Move it to 20 hours from now (outside the booking rules, fine for this test).
update public.bookings set during = tstzrange(now() + interval '20 hours', now() + interval '20 hours 50 minutes'),
  blocked_during = tstzrange(now() + interval '20 hours', now() + interval '21 hours'),
  hold_expires_at = now() + interval '4 days'
 where id = :'rm';
delete from public.notifications where booking_id = :'rm' and kind = 'booking_rescheduled';
update public.bookings set created_at = now() - interval '3 days' where id = :'rm';
select public.queue_due_reminders();
select public.queue_due_reminders();
select is((select count(*) from public.notifications where booking_id = :'rm' and kind = 'reminder_24h')::int, 2,
  '24-hour reminder to both, queued once');
select is((select count(*) from public.notifications where booking_id = :'rm' and kind = 'reminder_1h')::int, 0, 'no 1-hour reminder yet');

-- A booking made 20 hours ahead skips the 24-hour reminder (the confirmation just went out).
update public.bookings set created_at = now() where id = :'rm';
delete from public.notifications where booking_id = :'rm' and kind = 'reminder_24h';
select public.queue_due_reminders();
select is((select count(*) from public.notifications where booking_id = :'rm' and kind = 'reminder_24h')::int, 0,
  'late booking skips the 24-hour reminder');

-- 1 hour before.
update public.bookings set created_at = now() - interval '3 days',
  during = tstzrange(now() + interval '50 minutes', now() + interval '100 minutes'),
  blocked_during = tstzrange(now() + interval '50 minutes', now() + interval '110 minutes'),
  hold_expires_at = now() + interval '4 days'
 where id = :'rm';
delete from public.notifications where booking_id = :'rm' and kind = 'booking_rescheduled';
select public.queue_due_reminders();
select is((select count(*) from public.notifications where booking_id = :'rm' and kind = 'reminder_1h')::int, 2, '1-hour reminder to both');

-- Worker functions are service-only.
select tests.as_anon();
select throws_ok('select public.claim_notifications(10)', '42501', null, 'anon cannot claim messages');
select tests.as_user(:'a');
select throws_ok(format('select public.booking_context(%L)', :'h'), '42501', null, 'psychologist cannot call the worker API');
select tests.as_service();
select is((select count(*) from public.claim_notifications(100))::int,
  (select count(*) from public.notifications where status = 'queued' and send_after <= now())::int, 'worker claims every due message');
select is((select count(*) from public.claim_notifications(100))::int, 0, 'claimed messages are not handed out twice');

select * from finish();
rollback;
