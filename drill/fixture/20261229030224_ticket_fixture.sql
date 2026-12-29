-- Disposable fixture only. Every seat, including D04, is public synthetic data.
CREATE TABLE public.tickets (
  seat text PRIMARY KEY CHECK (seat IN ('A01','B12','C15','D04')),
  status text NOT NULL CHECK (status IN ('confirmed','issued','cancelled'))
);
ALTER TABLE public.tickets ENABLE ROW LEVEL SECURITY;
CREATE POLICY read_synthetic_tickets ON public.tickets FOR SELECT TO anon
  USING (seat IN ('A01','B12','C15','D04'));
GRANT SELECT ON public.tickets TO anon;

INSERT INTO public.tickets(seat,status)
VALUES ('A01','confirmed'),('B12','confirmed'),('D04','cancelled');
