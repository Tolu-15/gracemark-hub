-- Read-only review: run before the historical billing migration.
-- Missing invoices only; a fee structure is not proof the fee is unpaid offline.
with period as (
 select * from gracemark_billing_private.current_period()
), candidates as (
 select a.name as session,f.term,c.name as class,s.admission_no,
  coalesce(to_jsonb(s)->>'full_name',to_jsonb(s)->>'name') as student,
  e.id as enrollment_id,f.id as fee_structure_id,e.enrolled_at,f.total_amount,
  t.end_date,
  exists(select 1 from public.attendance_records r where r.enrollment_id=e.id and r.term=f.term
    and (r.am_present is true or r.pm_present is true)) as attendance_evidence,
  exists(select 1 from public.result_snapshots r where r.enrollment_id=e.id and r.term=f.term) as report_evidence
 from period p
 join public.fee_structures f on f.academic_session_id=p.session_id and f.term::text<p.term_code
 join public.academic_sessions a on a.id=f.academic_session_id
 join public.classes c on c.id=f.class_id
 join public.student_enrollments e on e.academic_session_id=f.academic_session_id
   and e.class_id=f.class_id and e.status='active'
 join public.students s on s.id=e.student_id
 left join public.academic_terms t on t.academic_session_id=f.academic_session_id and t.term_code=f.term
 where f.total_amount>0 and not exists(
   select 1 from public.payment_invoices i join public.fee_structures old on old.id=i.fee_structure_id
   where i.enrollment_id=e.id and old.academic_session_id=f.academic_session_id and old.term=f.term
 )
)
select *,case when (end_date is not null and (enrolled_at at time zone 'Africa/Lagos')::date<=end_date)
 or attendance_evidence or report_evidence then 'Eligible - reconcile offline payments before release'
 else 'Review required - earlier enrollment not established' end as decision
from candidates order by session,term,class,admission_no;
