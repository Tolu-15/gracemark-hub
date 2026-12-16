#!/bin/sh
# Run from repository root. Only the isolated fixture container is touched.
set -eu
db=$(docker run --rm -d --network none --tmpfs /var/lib/postgresql/data -e POSTGRES_HOST_AUTH_METHOD=trust postgres:17-alpine)
trap 'docker stop -t 1 "$db" >/dev/null' EXIT
docker exec "$db" mkdir -p /test/scripts /test/supabase
docker cp scripts/test-billing-coverage.sql "$db":/test/scripts/
docker cp supabase/migrations "$db":/test/supabase/
until docker exec "$db" pg_isready -U postgres >/dev/null; do sleep 1; done
docker exec "$db" psql -q -X -U postgres -f /test/scripts/test-billing-coverage.sql
run_sql() {
  docker exec "$db" psql -X -qAt -v ON_ERROR_STOP=1 -U postgres -c "$1"
}

# Start an enrollment while its matching schedule is still uncommitted.
run_sql "begin;
 insert into fee_structures(id,academic_session_id,term,class_id,tuition_amount)
 values(fixture_id(6),fixture_id(3),'term2',fixture_id(2),225);
 select pg_sleep(2); commit;" &
writer=$!
tries=0
until [ "$(run_sql "select count(*) from pg_locks where locktype='advisory' and classid=183540 and objid=1 and granted")" = 1 ]; do
  tries=$((tries+1))
  [ "$tries" -lt 20 ] || exit 1
  sleep 0.05
done
run_sql "insert into student_enrollments(student_id,academic_session_id,class_id)
 values(fixture_id(1009),fixture_id(3),fixture_id(2))"
wait "$writer"
run_sql "select check_fixture(count(*)=1 and sum(total_amount)=225,'concurrent enrollment and fee')
 from payment_invoices where student_id=fixture_id(1009) and fee_structure_id=fixture_id(6)"
echo "PostgreSQL billing checks passed"
