#!/usr/bin/env bash
# End-to-end check of the customer path against a running server.
# Needs: curl and node. It reads the database through scripts/sql-runner.js,
# so it does not need the mysql program on the path. Reads DB_* from .env.
#
#   bash scripts/smoke-test.sh
#   BASE_URL=http://localhost:3000 bash scripts/smoke-test.sh
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BASE="${BASE_URL:-http://localhost:3000}"

if [ -f "$ROOT/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  . "$ROOT/.env"
  set +a
fi

DB_HOST="${DB_HOST:-localhost}"
DB_PORT="${DB_PORT:-3306}"
DB_USER="${DB_USER:-root}"
DB_PASSWORD="${DB_PASSWORD:-}"
DB_NAME="${DB_NAME:-dessert_order}"

BODY="$(mktemp)"
JAR_A="$(mktemp)"
JAR_B="$(mktemp)"
JAR_C="$(mktemp)"
JAR_D="$(mktemp)"
JAR_E="$(mktemp)"
FAILED=0

cleanup_files() {
  rm -f "$BODY" "$JAR_A" "$JAR_B" "$JAR_C" "$JAR_D" "$JAR_E"
}
trap cleanup_files EXIT

say() { printf '%s\n' "$*"; }
fail() { printf 'FAIL: %s\n' "$*" >&2; cat "$BODY" 2>/dev/null; printf '\n' >&2; FAILED=1; }
pass() { printf 'ok - %s\n' "$*"; }
expect() { if [ "$1" = "$2" ]; then pass "$3"; else fail "$3: expected $1, got $2"; fi; }

sql() {
  ( cd "$ROOT" && node scripts/sql-runner.js "$1" )
}

# field <js expression on `d`>  -> prints the result from the last response
field() {
  node -e '
    let s = "";
    process.stdin.on("data", d => s += d).on("end", () => {
      const d = JSON.parse(s);
      const v = eval(process.argv[1]);
      console.log(typeof v === "object" ? JSON.stringify(v) : String(v));
    });
  ' "$1" < "$BODY"
}

code() { # code METHOD PATH JAR [json]
  local method="$1" path="$2" jar="$3" data="${4:-}"
  if [ -n "$data" ]; then
    curl -s -b "$jar" -c "$jar" -X "$method" -H 'Content-Type: application/json' \
      -d "$data" -o "$BODY" -w '%{http_code}' "$BASE$path"
  else
    curl -s -b "$jar" -c "$jar" -X "$method" -o "$BODY" -w '%{http_code}' "$BASE$path"
  fi
}

STAMP="$(date +%s)$RANDOM"
USER_A="smoke_a_$STAMP"
USER_B="smoke_b_$STAMP"
PASS_A="SmokePass123"
PASS_B="SmokePass456"

ADMIN_USER="smoke_admin_$STAMP"
STAFF_USER="smoke_staff_$STAMP"
NEW_STAFF_USER="smoke_new_$STAMP"
PASS_ADMIN="AdminSmoke123"
PASS_STAFF="StaffSmoke123"
TEMP_PASS="TempPass123"
DUE="$(date -u -d '+7 days' +%Y-%m-%dT%H:%M 2>/dev/null || date -u -v+7d +%Y-%m-%dT%H:%M)"

cleanup_data() {
  local users
  # Allergen checks point at a login, so let them go before any account goes.
  sql "UPDATE dessert SET allergen_checked_at = NULL, allergen_checked_by = NULL
        WHERE allergen_checked_by IN (SELECT user_id FROM user_account
                                      WHERE username LIKE 'smoke\\_%')" >/dev/null 2>&1
  # The allergen-check and cancel test desserts live in the Smoke Edit category.
  sql "DELETE FROM dessert_size WHERE dessert_id IN
        (SELECT dessert_id FROM dessert WHERE name LIKE 'Smoke Aller%'
           OR name LIKE 'Smoke Cancel%')" >/dev/null 2>&1
  sql "DELETE FROM dessert WHERE name LIKE 'Smoke Aller%'
        OR name LIKE 'Smoke Cancel%'" >/dev/null 2>&1
  # Purchases next: they point at a supplier and at an employee, and they
  # own stock movements. Deleting one cascades to both.
  sql "DELETE FROM purchase WHERE supplier_id IN
        (SELECT supplier_id FROM supplier WHERE name LIKE 'Smoke %')
        OR created_by IN (SELECT e.employee_id FROM employee e
                          JOIN user_account u ON u.user_id = e.user_id
                          WHERE u.username LIKE 'smoke\_%')" >/dev/null 2>&1
  sql "DELETE FROM supplier WHERE name LIKE 'Smoke %'" >/dev/null 2>&1
  # Stock next: it points at both the ingredient and the order.
  sql "DELETE FROM stock_movement WHERE ingredient_id IN
        (SELECT ingredient_id FROM ingredient WHERE name LIKE 'Smoke %')" >/dev/null 2>&1
  # Every test account starts with smoke_, so old ones are found even when a
  # run stopped early and left accounts this script no longer names.
  users="'$USER_A','$USER_B'"
  smoke_user="u.username LIKE 'smoke\\_%'"
  sql "DELETE h FROM order_status_history h JOIN orders o ON o.order_id = h.order_id
        JOIN customer c ON c.customer_id = o.customer_id
        JOIN user_account u ON u.user_id = c.user_id
        WHERE u.username IN ($users) OR $smoke_user" >/dev/null 2>&1
  sql "DELETE p FROM payment p JOIN orders o ON o.order_id = p.order_id
        JOIN customer c ON c.customer_id = o.customer_id
        JOIN user_account u ON u.user_id = c.user_id
        WHERE u.username IN ($users) OR $smoke_user" >/dev/null 2>&1
  sql "DELETE i FROM order_item i JOIN orders o ON o.order_id = i.order_id
        JOIN customer c ON c.customer_id = o.customer_id
        JOIN user_account u ON u.user_id = c.user_id
        WHERE u.username IN ($users) OR $smoke_user" >/dev/null 2>&1
  sql "DELETE o FROM orders o JOIN customer c ON c.customer_id = o.customer_id
        JOIN user_account u ON u.user_id = c.user_id
        WHERE u.username IN ($users) OR $smoke_user" >/dev/null 2>&1
  sql "DELETE FROM customer WHERE user_id IN
        (SELECT user_id FROM user_account WHERE username IN ($users) OR username LIKE 'smoke\\_%')" >/dev/null 2>&1
  sql "DELETE FROM user_account WHERE username IN ($users) OR username LIKE 'smoke\\_%'" >/dev/null 2>&1
  sql "DELETE i FROM order_item i JOIN dessert_size s ON s.size_id = i.size_id
        JOIN dessert d ON d.dessert_id = s.dessert_id
        WHERE d.name = 'Smoke Test Cake'" >/dev/null 2>&1
  sql "DELETE FROM dessert_size WHERE dessert_id IN
        (SELECT dessert_id FROM dessert WHERE name = 'Smoke Test Cake')" >/dev/null 2>&1
  sql "DELETE FROM dessert WHERE name = 'Smoke Test Cake'" >/dev/null 2>&1
  sql "DELETE FROM category WHERE name = 'Smoke Test'" >/dev/null 2>&1

  # The staff and admin side rows from the later checks
  local emps emp_ids
  emps="'$ADMIN_USER','$STAFF_USER','$NEW_STAFF_USER'"
  emp_ids="$(sql "SELECT e.employee_id FROM employee e
                  JOIN user_account u ON u.user_id = e.user_id
                  WHERE u.username IN ($emps)" | tr '\n' ',' | sed 's/,$//')"
  if [ -n "$emp_ids" ]; then
    sql "DELETE h FROM order_status_history h JOIN orders o ON o.order_id = h.order_id
          WHERE o.handled_by IN ($emp_ids)" >/dev/null 2>&1
    sql "DELETE p FROM payment p JOIN orders o ON o.order_id = p.order_id
          WHERE o.handled_by IN ($emp_ids)" >/dev/null 2>&1
    sql "DELETE i FROM order_item i JOIN orders o ON o.order_id = i.order_id
          WHERE o.handled_by IN ($emp_ids)" >/dev/null 2>&1
    sql "DELETE FROM orders WHERE handled_by IN ($emp_ids)" >/dev/null 2>&1
    sql "DELETE FROM payment WHERE recorded_by IN ($emp_ids)" >/dev/null 2>&1
    sql "DELETE FROM employee WHERE employee_id IN ($emp_ids)" >/dev/null 2>&1
  fi
  sql "DELETE FROM employee WHERE last_name IN ('SmokeNew', 'SmokeNoLogin')" >/dev/null 2>&1
  sql "DELETE FROM user_account WHERE username IN ($emps)" >/dev/null 2>&1
  sql "DELETE FROM customer WHERE user_id IS NULL AND last_name = 'SmokeCounter'" >/dev/null 2>&1
  sql "DELETE i FROM order_item i JOIN dessert_size s ON s.size_id = i.size_id
        JOIN dessert d ON d.dessert_id = s.dessert_id
        WHERE d.name LIKE 'Smoke Edit%'" >/dev/null 2>&1
  sql "DELETE FROM dessert_size WHERE dessert_id IN
        (SELECT dessert_id FROM dessert WHERE name LIKE 'Smoke Edit%')" >/dev/null 2>&1
  sql "DELETE FROM dessert WHERE name LIKE 'Smoke Edit%'" >/dev/null 2>&1
  sql "DELETE FROM category WHERE name = 'Smoke Edit'" >/dev/null 2>&1

  # The kitchen side rows: promo codes, ingredients and allergens
  sql "DELETE FROM discount WHERE code LIKE 'SMOKE%'" >/dev/null 2>&1
  sql "DELETE FROM ingredient WHERE name LIKE 'Smoke %'" >/dev/null 2>&1
  sql "DELETE FROM allergen WHERE name LIKE 'Smoke %'" >/dev/null 2>&1

  # Last, a wider sweep. A run that stopped early can leave accounts, staff
  # and customers that this run does not name. All of them start with smoke_.
  local old_emp_ids
  old_emp_ids="$(sql "SELECT e.employee_id FROM employee e
                      JOIN user_account u ON u.user_id = e.user_id
                      WHERE u.username LIKE 'smoke\\_%'" | tr '\n' ',' | sed 's/,$//')"
  if [ -n "$old_emp_ids" ]; then
    sql "DELETE h FROM order_status_history h JOIN orders o ON o.order_id = h.order_id
          WHERE o.handled_by IN ($old_emp_ids)" >/dev/null 2>&1
    sql "DELETE p FROM payment p JOIN orders o ON o.order_id = p.order_id
          WHERE o.handled_by IN ($old_emp_ids)" >/dev/null 2>&1
    sql "DELETE i FROM order_item i JOIN orders o ON o.order_id = i.order_id
          WHERE o.handled_by IN ($old_emp_ids)" >/dev/null 2>&1
    sql "DELETE FROM orders WHERE handled_by IN ($old_emp_ids)" >/dev/null 2>&1
    sql "DELETE FROM payment WHERE recorded_by IN ($old_emp_ids)" >/dev/null 2>&1
    sql "DELETE FROM purchase WHERE created_by IN ($old_emp_ids)" >/dev/null 2>&1
    sql "DELETE FROM stock_movement WHERE logged_by IN ($old_emp_ids)" >/dev/null 2>&1
    sql "DELETE FROM employee WHERE employee_id IN ($old_emp_ids)" >/dev/null 2>&1
  fi
  sql "DELETE FROM customer WHERE user_id IN
        (SELECT user_id FROM user_account WHERE username LIKE 'smoke\\_%')" >/dev/null 2>&1
  sql "DELETE FROM user_account WHERE username LIKE 'smoke\\_%'" >/dev/null 2>&1
}

say "Smoke test against $BASE (database $DB_NAME)"

# 1. Server up?
c="$(curl -s -o /dev/null -w '%{http_code}' "$BASE/login.html")"
[ "$c" = "200" ] || { say "The server is not reachable at $BASE. Start it with: npm start"; exit 1; }
pass "server answers on /login.html"

# The database comes through node, so say so plainly when it is not reachable.
if ! sql "SELECT 1" >/dev/null 2>&1; then
  say "The script cannot reach the database. Check DB_HOST, DB_USER, DB_PASSWORD and DB_NAME in .env."
  say "The server's own database must be running first."
  exit 1
fi
pass "the database answers"

# An older database is missing a column or a table, and then a hundred checks
# fail with a database error. Find that out once, plainly, before they start.
for old_probe in "SELECT version FROM orders LIMIT 1" \
                 "SELECT 1 FROM supplier LIMIT 1" \
                 "SELECT 1 FROM purchase LIMIT 1" \
                 "SELECT 1 FROM purchase_item LIMIT 1" \
                 "SELECT purchase_id FROM stock_movement LIMIT 1"; do
  if ! sql "$old_probe" >/dev/null 2>&1; then
    say "Your database was made from an older schema.sql. It is missing a column or a table."
    say "Run this once to add what is missing and keep your data:  node scripts/upgrade-db.js"
    say "Or drop the database and load schema.sql and demo_data.sql again."
    exit 1
  fi
done
# Test rows left behind by an earlier run would make this run fail too.
cleanup_data

# 2. A known test dessert, only if the menu has none from the shop yet
sql "INSERT INTO category (name) SELECT 'Smoke Test' FROM DUAL
      WHERE NOT EXISTS (SELECT 1 FROM category WHERE name = 'Smoke Test')" >/dev/null
sql "INSERT INTO dessert (category_id, name, description, lead_time_days)
      SELECT category_id, 'Smoke Test Cake', 'Made by the smoke test', 0
      FROM category WHERE name = 'Smoke Test'
        AND NOT EXISTS (SELECT 1 FROM dessert WHERE name = 'Smoke Test Cake')" >/dev/null
sql "INSERT INTO dessert_size (dessert_id, label, price, recipe_multiplier)
      SELECT dessert_id, 'Whole', 250.00, 4.00 FROM dessert
      WHERE name = 'Smoke Test Cake'
        AND NOT EXISTS (SELECT 1 FROM dessert_size s WHERE s.dessert_id = dessert.dessert_id AND s.label = 'Whole')" >/dev/null
pass "test dessert is in the database"

# 3. Anonymous calls are refused
expect "401" "$(code GET /api/me "$JAR_A")" "anonymous GET /api/me is 401"

# 4. Customer self-registration
expect "201" "$(code POST /api/register "$JAR_A" "{\"username\":\"$USER_A\",\"password\":\"$PASS_A\",\"first_name\":\"Ana\",\"last_name\":\"Santos\",\"middle_initial\":\"B\",\"phone\":\"09171234567\",\"address\":\"12 Mabini St, Quezon City\"}")" "register customer A"
expect "customer" "$(field 'd.role')" "new account has role customer"
expect "Ana" "$(field 'd.customer.first_name')" "register saved first_name"
expect "Santos" "$(field 'd.customer.last_name')" "register saved last_name"
expect "B" "$(field 'd.customer.middle_initial')" "register saved middle initial"

expect "409" "$(code POST /api/register "$JAR_B" "{\"username\":\"$USER_A\",\"password\":\"$PASS_A\",\"first_name\":\"Ana\",\"last_name\":\"Santos\",\"phone\":\"09171234567\"}")" "same username is refused"

# 5. Login, /me, logout and login again
expect "200" "$(code POST /api/login "$JAR_A" "{\"username\":\"$USER_A\",\"password\":\"$PASS_A\"}")" "login customer A"
expect "$USER_A" "$(field 'd.username')" "login returns the right account"
expect "200" "$(code POST /api/logout "$JAR_A")" "logout"
expect "401" "$(code GET /api/me "$JAR_A")" "after logout /api/me is 401"
expect "200" "$(code POST /api/login "$JAR_A" "{\"username\":\"$USER_A\",\"password\":\"$PASS_A\"}")" "login again"

# 6. Menu
expect "200" "$(code GET /api/menu "$JAR_A")" "read the menu as a customer"
# The test dessert, not the first size on the menu: demo data can sit in
# front of it, and the totals below must not move because of a demo row.
SIZE_ID="$(field "d.flatMap(c => c.desserts).find(x => x.name === 'Smoke Test Cake').sizes[0].size_id")"
PRICE="$(field "Number(d.flatMap(c => c.desserts).find(x => x.name === 'Smoke Test Cake').sizes[0].price)")"
expect "200" "$(code GET /api/me "$JAR_A")" "read /api/me"
FEE="$(field 'Number(d.delivery_fee)')"
[ -n "$SIZE_ID" ] || fail "menu has no size to order"
pass "menu has size $SIZE_ID at PHP $PRICE"

# 7. Place an order: 2 + 1 of the same size, delivery
EXPECT_SUB="$(node -e "console.log((Number('$PRICE') * 3).toFixed(2))")"
EXPECT_TOTAL="$(node -e "console.log((Number('$PRICE') * 3 + Number('$FEE')).toFixed(2))")"
expect "201" "$(code POST /api/orders "$JAR_A" "{\"fulfillment_type\":\"delivery\",\"delivery_address\":\"12 Mabini St, Quezon City\",\"due_date\":\"$DUE\",\"items\":[{\"size_id\":$SIZE_ID,\"quantity\":2,\"note\":\"Happy Birthday, Ana\"},{\"size_id\":$SIZE_ID,\"quantity\":1,\"note\":\"\"}]}")" "place a delivery order"
ORDER_ID="$(field 'd.order_id')"
expect "pending" "$(field 'd.status')" "new order is pending"
expect "$EXPECT_SUB" "$(field 'Number(d.subtotal).toFixed(2)')" "subtotal comes from dessert_size.price"
expect "$EXPECT_TOTAL" "$(field 'Number(d.total).toFixed(2)')" "total adds the server delivery fee"

# 8. A price sent by the browser is ignored
expect "201" "$(code POST /api/orders "$JAR_A" "{\"fulfillment_type\":\"pickup\",\"due_date\":\"$DUE\",\"items\":[{\"size_id\":$SIZE_ID,\"quantity\":1,\"price\":1,\"unit_price\":1}],\"total\":1}")" "place a pickup order with fake prices"
ORDER_ID2="$(field 'd.order_id')"
expect "$(node -e "console.log(Number('$PRICE').toFixed(2))")" "$(field 'Number(d.total).toFixed(2)')" "server ignored the browser price"

# 9. My orders
expect "200" "$(code GET /api/my/orders "$JAR_A")" "list my orders"
expect "2" "$(field 'd.length')" "both orders are listed"
expect "2" "$(field "d.find(o => o.order_id === ${ORDER_ID}).items.length")" "list shows the order items"
expect "200" "$(code GET "/api/my/orders/$ORDER_ID" "$JAR_A")" "read one order"
expect "3" "$(field 'd.items.reduce((s, i) => s + i.quantity, 0)')" "order detail has 3 items"
expect "$(node -e "console.log(Number('$PRICE').toFixed(2))")" "$(field 'Number(d.items[0].unit_price).toFixed(2)')" "unit price is locked from the size"
expect "pending" "$(field 'd.history[0].status')" "status history starts at pending"

# 10. Payments
expect "201" "$(code POST "/api/orders/$ORDER_ID/payments" "$JAR_A" '{"amount":10,"method":"gcash"}')" "record a GCash payment"
expect "200" "$(code GET "/api/my/orders/$ORDER_ID" "$JAR_A")" "re-read the order after payment"
expect "10.00" "$(field 'Number(d.payments[0].amount).toFixed(2)')" "payment is stored"
expect "gcash" "$(field 'd.payments[0].method')" "payment method is stored"
expect "$(node -e "console.log((Number('$EXPECT_TOTAL') - 10).toFixed(2))")" "$(field 'Number(d.balance).toFixed(2)')" "balance is total minus paid"
expect "400" "$(code POST "/api/orders/$ORDER_ID/payments" "$JAR_A" '{"amount":99999,"method":"cash"}')" "overpayment is refused"
expect "400" "$(code POST "/api/orders/$ORDER_ID/payments" "$JAR_A" '{"amount":5,"method":"crypto"}')" "bad payment method is refused"

# 11. Cancel
expect "200" "$(code POST "/api/orders/$ORDER_ID/cancel" "$JAR_A")" "cancel a pending order"
expect "200" "$(code GET "/api/my/orders/$ORDER_ID" "$JAR_A")" "read the cancelled order"
expect "cancelled" "$(field 'd.status')" "order is cancelled"
expect "0" "$(field 'Number(d.balance)')" "cancelled order has no balance"
expect "400" "$(code POST "/api/orders/$ORDER_ID/cancel" "$JAR_A")" "cancel twice is refused"
expect "400" "$(code POST "/api/orders/$ORDER_ID/payments" "$JAR_A" '{"amount":5,"method":"cash"}')" "payment on a cancelled order is refused"

# 12. A second customer cannot see or change customer A's order
expect "201" "$(code POST /api/register "$JAR_B" "{\"username\":\"$USER_B\",\"password\":\"$PASS_B\",\"first_name\":\"Ben\",\"last_name\":\"Cruz\",\"phone\":\"09179876543\"}")" "register customer B"
expect "404" "$(code GET "/api/my/orders/$ORDER_ID2" "$JAR_B")" "customer B cannot read A's order"
expect "404" "$(code POST "/api/orders/$ORDER_ID2/cancel" "$JAR_B")" "customer B cannot cancel A's order"
expect "404" "$(code POST "/api/orders/$ORDER_ID2/payments" "$JAR_B" '{"amount":5,"method":"cash"}')" "customer B cannot pay A's order"

# 13. Role gates
expect "403" "$(code GET /api/staff "$JAR_A")" "customer refused on the admin route /api/staff"
expect "403" "$(code GET /api/orders "$JAR_A")" "customer refused on the staff route /api/orders"
expect "403" "$(code GET /api/staff "$JAR_B")" "the second customer is refused too"
expect "400" "$(code POST /api/me/password "$JAR_A" "{\"current_password\":\"wrong\",\"new_password\":\"NewPass123\"}")" "wrong current password is refused"

# 14. Change password and log in with the new one
expect "200" "$(code POST /api/me/password "$JAR_A" "{\"current_password\":\"$PASS_A\",\"new_password\":\"NewPass123\"}")" "change password"
expect "401" "$(code POST /api/login "$JAR_A" "{\"username\":\"$USER_A\",\"password\":\"$PASS_A\"}")" "old password no longer works"
expect "200" "$(code POST /api/login "$JAR_A" "{\"username\":\"$USER_A\",\"password\":\"NewPass123\"}")" "new password works"
expect "0" "$(field 'Number(d.must_change_password)')" "password change cleared the flag"

# 15. Seed an admin login and a staff login (a fresh database has none)
hash_of() {
  ( cd "$ROOT" && node -e 'require("bcryptjs").hash(process.argv[1], 12).then(h => console.log(h))' "$1" )
}
HASH_ADMIN="$(hash_of "$PASS_ADMIN")"
HASH_STAFF="$(hash_of "$PASS_STAFF")"
if [ -z "$HASH_ADMIN" ] || [ -z "$HASH_STAFF" ]; then
  say "Could not hash a password. Run npm install first."
  exit 1
fi

sql "INSERT INTO user_account (username, password_hash, role)
      VALUES ('$ADMIN_USER', '$HASH_ADMIN', 'admin')" >/dev/null
ADMIN_UID="$(sql "SELECT user_id FROM user_account WHERE username = '$ADMIN_USER'")"
sql "INSERT INTO employee (user_id, last_name, first_name, phone, job_title, hire_date)
      VALUES ($ADMIN_UID, 'Smoke', 'Admin', '09001112222', 'Owner', CURDATE())" >/dev/null
ADMIN_EMP="$(sql "SELECT employee_id FROM employee WHERE user_id = $ADMIN_UID")"

sql "INSERT INTO user_account (username, password_hash, role)
      VALUES ('$STAFF_USER', '$HASH_STAFF', 'staff')" >/dev/null
STAFF_UID="$(sql "SELECT user_id FROM user_account WHERE username = '$STAFF_USER'")"
sql "INSERT INTO employee (user_id, last_name, first_name, phone, job_title, hire_date)
      VALUES ($STAFF_UID, 'Smoke', 'Staff', '09003334444', 'Baker', CURDATE())" >/dev/null
STAFF_EMP="$(sql "SELECT employee_id FROM employee WHERE user_id = $STAFF_UID")"
pass "seeded an admin login and a staff login"

# 16. Staff and admin log in
expect "200" "$(code POST /api/login "$JAR_C" "{\"username\":\"$ADMIN_USER\",\"password\":\"$PASS_ADMIN\"}")" "admin logs in"
expect "admin" "$(field 'd.role')" "the account has role admin"
expect "200" "$(code GET /api/staff "$JAR_C")" "admin reads the staff list"
expect "200" "$(code POST /api/login "$JAR_D" "{\"username\":\"$STAFF_USER\",\"password\":\"$PASS_STAFF\"}")" "staff logs in"
expect "200" "$(code GET /api/orders "$JAR_D")" "staff reads the order list"

# 17. The order list filters
for f in open today overdue unpaid refund all; do
  expect "200" "$(code GET "/api/orders?filter=$f" "$JAR_D")" "staff order filter: $f"
done
expect "400" "$(code GET "/api/orders?filter=nope" "$JAR_D")" "an unknown filter is refused"
expect "200" "$(code GET "/api/orders?filter=all" "$JAR_D")" "staff reads all orders"
expect "Ana B. Santos" "$(field "d.find(o => o.order_id === ${ORDER_ID2}).customer_name")" "a list row has the customer name"
expect "$(node -e "console.log(Number('$PRICE').toFixed(2))")" "$(field "Number(d.find(o => o.order_id === ${ORDER_ID2}).balance).toFixed(2)")" "a list row has the balance"

# 18. Staff status changes
expect "200" "$(code GET "/api/orders/$ORDER_ID2" "$JAR_D")" "staff reads one order"
expect "Ana" "$(field 'd.first_name')" "the staff order detail has the customer name"
expect "09171234567" "$(field 'd.phone')" "the staff order detail has the phone"
expect "1" "$(field 'd.items.length')" "the staff order detail has the items"
expect "baking" "$(field 'd.next_statuses[0]')" "a pending order may go to baking"
expect "200" "$(code PATCH "/api/orders/$ORDER_ID2/status" "$JAR_D" '{"status":"baking","version":0}')" "staff moves the order to baking"
expect "baking" "$(sql "SELECT status FROM orders WHERE order_id = $ORDER_ID2")" "the order is baking in the database"
expect "1" "$(sql "SELECT COUNT(*) FROM order_status_history WHERE order_id = $ORDER_ID2 AND status = 'baking' AND changed_by = $STAFF_UID")" "baking is in the history with the staff account"
expect "200" "$(code PATCH "/api/orders/$ORDER_ID2/status" "$JAR_D" '{"status":"ready","version":1}')" "staff moves the order to ready"
expect "1" "$(sql "SELECT COUNT(*) FROM order_status_history WHERE order_id = $ORDER_ID2 AND status = 'ready'")" "ready is in the history"
expect "400" "$(code PATCH "/api/orders/$ORDER_ID2/status" "$JAR_D" '{"status":"draft","version":2}')" "a ready order cannot go back to draft"
expect "400" "$(code PATCH "/api/orders/$ORDER_ID2/status" "$JAR_D" '{"status":"ready","version":2}')" "the same status is refused"
ORDER_ID_VERSION="$(sql "SELECT version FROM orders WHERE order_id = $ORDER_ID")"
expect "400" "$(code PATCH "/api/orders/$ORDER_ID/status" "$JAR_D" '{"status":"pending","version":'"$ORDER_ID_VERSION"'}')" "a cancelled order stays cancelled"

# 19. Staff payments and admin refunds
expect "201" "$(code POST "/api/orders/$ORDER_ID2/payments" "$JAR_D" '{"amount":20,"method":"cash"}')" "staff records a payment"
expect "$STAFF_EMP" "$(sql "SELECT recorded_by FROM payment WHERE order_id = $ORDER_ID2 ORDER BY payment_id DESC LIMIT 1")" "the payment is against the staff employee"
expect "400" "$(code POST "/api/orders/$ORDER_ID2/payments" "$JAR_D" '{"amount":99999,"method":"cash"}')" "a staff payment over the balance is refused"
expect "400" "$(code POST "/api/orders/$ORDER_ID2/refunds" "$JAR_C" '{"amount":5,"method":"cash"}')" "a refund on an order that is not cancelled is refused"
expect "400" "$(code POST "/api/orders/$ORDER_ID/refunds" "$JAR_C" '{"amount":99,"method":"cash"}')" "a refund more than what was paid is refused"
expect "201" "$(code POST "/api/orders/$ORDER_ID/refunds" "$JAR_C" '{"amount":10,"method":"cash"}')" "a refund on a cancelled order is accepted"
expect "-10.00" "$(sql "SELECT amount FROM payment WHERE order_id = $ORDER_ID ORDER BY payment_id DESC LIMIT 1")" "the refund is a negative payment"
expect "$ADMIN_EMP" "$(sql "SELECT recorded_by FROM payment WHERE order_id = $ORDER_ID ORDER BY payment_id DESC LIMIT 1")" "the refund is against the admin employee"
expect "400" "$(code POST "/api/orders/$ORDER_ID/refunds" "$JAR_C" '{"amount":1,"method":"cash"}')" "a refund with nothing left to give back is refused"

# 20. A counter order for a customer who is not logged in
expect "201" "$(code POST /api/customers "$JAR_D" "{\"first_name\":\"Cara\",\"last_name\":\"SmokeCounter\",\"phone\":\"0909$STAMP\"}")" "staff adds a walk-in customer"
COUNTER_CUST="$(field 'd.customer_id')"
expect "1" "$(sql "SELECT COUNT(*) FROM customer WHERE customer_id = $COUNTER_CUST AND user_id IS NULL")" "the walk-in customer has no login"
expect "200" "$(code GET "/api/customers?q=SmokeCounter" "$JAR_D")" "staff searches the customers"
expect "1" "$(field 'd.length')" "the walk-in customer is found"
expect "201" "$(code POST /api/orders "$JAR_D" "{\"customer_id\":$COUNTER_CUST,\"fulfillment_type\":\"pickup\",\"due_date\":\"$DUE\",\"items\":[{\"size_id\":$SIZE_ID,\"quantity\":1}]}")" "staff places a counter order"
COUNTER_ORDER="$(field 'd.order_id')"
expect "pending" "$(field 'd.status')" "the counter order is pending"
expect "$COUNTER_CUST" "$(sql "SELECT customer_id FROM orders WHERE order_id = $COUNTER_ORDER")" "the counter order belongs to that customer"
expect "$STAFF_EMP" "$(sql "SELECT handled_by FROM orders WHERE order_id = $COUNTER_ORDER")" "the counter order has the staff member as handler"
expect "400" "$(code POST /api/orders "$JAR_D" "{\"fulfillment_type\":\"pickup\",\"due_date\":\"$DUE\",\"items\":[{\"size_id\":$SIZE_ID,\"quantity\":1}]}")" "a staff order without a customer is refused"
expect "201" "$(code POST /api/orders "$JAR_A" "{\"customer_id\":$COUNTER_CUST,\"fulfillment_type\":\"pickup\",\"due_date\":\"$DUE\",\"items\":[{\"size_id\":$SIZE_ID,\"quantity\":1}]}")" "a customer order is placed"
IGNORED_ORDER="$(field 'd.order_id')"
expect "$(sql "SELECT customer_id FROM customer c JOIN user_account u ON u.user_id = c.user_id WHERE u.username = '$USER_A'")" "$(sql "SELECT customer_id FROM orders WHERE order_id = $IGNORED_ORDER")" "a customer order stays their own, whatever customer_id they send"

# 21. Staff accounts (admin only)
expect "201" "$(code POST /api/staff "$JAR_C" "{\"first_name\":\"Nico\",\"last_name\":\"SmokeNew\",\"phone\":\"09005556666\",\"job_title\":\"Cashier\",\"username\":\"$NEW_STAFF_USER\",\"password\":\"$TEMP_PASS\"}")" "admin adds an employee with a login"
NEW_EMP="$(field 'd.employee_id')"
expect "staff" "$(sql "SELECT role FROM user_account WHERE username = '$NEW_STAFF_USER'")" "the new login has role staff"
expect "1" "$(sql "SELECT must_change_password FROM user_account WHERE username = '$NEW_STAFF_USER'")" "the new login must change its password"
expect "201" "$(code POST /api/staff "$JAR_C" '{"first_name":"Mila","last_name":"SmokeNoLogin","phone":"09007778888","job_title":"Helper"}')" "admin adds an employee without a login"
NOEMP="$(field 'd.employee_id')"
expect "1" "$(sql "SELECT COUNT(*) FROM employee WHERE employee_id = $NOEMP AND user_id IS NULL")" "the employee without a login has no account"
expect "409" "$(code POST /api/staff "$JAR_C" "{\"first_name\":\"Dup\",\"last_name\":\"SmokeNew\",\"phone\":\"09005556667\",\"job_title\":\"Cashier\",\"username\":\"$NEW_STAFF_USER\",\"password\":\"$TEMP_PASS\"}")" "a username already used is refused"
expect "200" "$(code PATCH "/api/staff/$NEW_EMP" "$JAR_C" '{"is_active":false}')" "admin disables an employee"
expect "0" "$(sql "SELECT is_active FROM user_account WHERE username = '$NEW_STAFF_USER'")" "the login is disabled with the employee"
expect "401" "$(code POST /api/login "$JAR_E" "{\"username\":\"$NEW_STAFF_USER\",\"password\":\"$TEMP_PASS\"}")" "a disabled login cannot log in"
expect "200" "$(code PATCH "/api/staff/$NEW_EMP" "$JAR_C" '{"is_active":true}')" "admin enables the employee again"
expect "200" "$(code POST /api/login "$JAR_E" "{\"username\":\"$NEW_STAFF_USER\",\"password\":\"$TEMP_PASS\"}")" "the login works again"
expect "1" "$(field 'Number(d.must_change_password)')" "the new staff must change the password at the first login"
expect "403" "$(code GET /api/orders "$JAR_E")" "a pending password change blocks other routes"
expect "200" "$(code POST /api/me/password "$JAR_E" "{\"current_password\":\"$TEMP_PASS\",\"new_password\":\"TempPass456\"}")" "the new staff changes the password"
expect "200" "$(code GET /api/orders "$JAR_E")" "the new staff can work after the change"
expect "200" "$(code POST "/api/staff/$NEW_EMP/password" "$JAR_C" '{"password":"TempPass789"}')" "admin sets a temporary password"
expect "1" "$(sql "SELECT must_change_password FROM user_account WHERE username = '$NEW_STAFF_USER'")" "the temporary password must be changed at login"
expect "400" "$(code PATCH "/api/staff/$ADMIN_EMP" "$JAR_C" '{"is_active":false}')" "an admin account cannot be disabled"

# 22. Menu edits (admin only)
expect "201" "$(code POST /api/categories "$JAR_C" '{"name":"Smoke Edit"}')" "admin creates a category"
CAT_ID="$(field 'd.category_id')"
expect "409" "$(code POST /api/categories "$JAR_C" '{"name":"Smoke Edit"}')" "a category name already used is refused"
expect "200" "$(code PATCH "/api/categories/$CAT_ID" "$JAR_C" '{"is_active":false}')" "admin hides a category"
expect "200" "$(code GET /api/menu "$JAR_A")" "customer reads the menu again"
expect "false" "$(field "d.some(c => c.name === 'Smoke Edit')")" "a hidden category is not shown to customers"
expect "200" "$(code GET /api/menu "$JAR_D")" "staff reads the menu"
expect "true" "$(field "d.some(c => c.name === 'Smoke Edit')")" "staff still sees a hidden category"
expect "200" "$(code PATCH "/api/categories/$CAT_ID" "$JAR_C" '{"is_active":true}')" "admin shows the category again"
expect "201" "$(code POST /api/desserts "$JAR_C" "{\"category_id\":$CAT_ID,\"name\":\"Smoke Edit Cake\",\"description\":\"By the smoke test\",\"lead_time_days\":2,\"sizes\":[{\"label\":\"Mini\",\"price\":120,\"recipe_multiplier\":1},{\"label\":\"Whole\",\"price\":480,\"recipe_multiplier\":4}]}")" "admin creates a dessert with two sizes"
DESSERT_ID="$(field 'd.dessert_id')"
expect "2" "$(sql "SELECT COUNT(*) FROM dessert_size WHERE dessert_id = $DESSERT_ID")" "both sizes are saved"
expect "400" "$(code POST /api/desserts "$JAR_C" "{\"category_id\":$CAT_ID,\"name\":\"Smoke Edit Bad\",\"sizes\":[{\"label\":\"Mini\",\"price\":1},{\"label\":\"mini\",\"price\":2}]}")" "two of the same size label are refused"
expect "400" "$(code POST /api/desserts "$JAR_C" "{\"category_id\":$CAT_ID,\"name\":\"Smoke Edit Bad\",\"sizes\":[]}")" "a dessert with no sizes is refused"
expect "400" "$(code POST /api/desserts "$JAR_C" "{\"category_id\":$CAT_ID,\"name\":\"Smoke Edit Bad\",\"sizes\":[{\"label\":\"Mini\",\"price\":-1}]}")" "a negative price is refused"
expect "400" "$(code POST /api/desserts "$JAR_C" "{\"category_id\":$CAT_ID,\"name\":\"Smoke Edit Bad\",\"sizes\":[{\"label\":\"Mini\",\"price\":10,\"recipe_multiplier\":0}]}")" "a zero recipe multiplier is refused"
LONG_NAME="$(printf 'x%.0s' {1..101})"
expect "400" "$(code POST /api/desserts "$JAR_C" "{\"category_id\":$CAT_ID,\"name\":\"$LONG_NAME\",\"sizes\":[{\"label\":\"Mini\",\"price\":10}]}")" "a dessert name over 100 characters is refused"
expect "201" "$(code POST "/api/desserts/$DESSERT_ID/sizes" "$JAR_C" '{"label":"Party","price":900,"recipe_multiplier":8}')" "admin adds a size"
SIZE_EDIT="$(field 'd.size_id')"
expect "409" "$(code POST "/api/desserts/$DESSERT_ID/sizes" "$JAR_C" '{"label":"Party","price":900}')" "a size label already on the dessert is refused"
expect "200" "$(code PATCH "/api/sizes/$SIZE_EDIT" "$JAR_C" '{"price":950}')" "admin changes a size price"
expect "950.00" "$(sql "SELECT price FROM dessert_size WHERE size_id = $SIZE_EDIT")" "the new price is saved"
expect "200" "$(code PATCH "/api/sizes/$SIZE_EDIT" "$JAR_C" '{"is_available":false}')" "admin makes a size unavailable"
expect "0" "$(sql "SELECT is_available FROM dessert_size WHERE size_id = $SIZE_EDIT")" "the size is unavailable in the database"
expect "200" "$(code GET /api/menu "$JAR_D")" "staff reads the menu"
expect "false" "$(field "d.flatMap(c => c.desserts).filter(x => x.name === 'Smoke Edit Cake').flatMap(x => x.sizes).some(s => s.label === 'Party' && s.is_available)")" "staff sees the size as unavailable"
expect "400" "$(code PATCH "/api/sizes/$SIZE_EDIT" "$JAR_C" '{"price":-5}')" "a negative size price is refused"

# 23. A customer is refused on every staff and admin route
expect "403" "$(code GET /api/orders "$JAR_A")" "customer refused: staff order list"
expect "403" "$(code GET "/api/orders/$ORDER_ID2" "$JAR_A")" "customer refused: staff order detail"
expect "403" "$(code PATCH "/api/orders/$ORDER_ID2/status" "$JAR_A" '{"status":"ready","version":2}')" "customer refused: status change"
expect "403" "$(code POST "/api/orders/$ORDER_ID/refunds" "$JAR_A" '{"amount":1,"method":"cash"}')" "customer refused: refunds"
expect "403" "$(code GET /api/customers "$JAR_A")" "customer refused: customer list"
expect "403" "$(code POST /api/customers "$JAR_A" '{"first_name":"X","last_name":"Y","phone":"09171234567"}')" "customer refused: add customer"
expect "403" "$(code GET /api/staff "$JAR_A")" "customer refused: staff list"
expect "403" "$(code POST /api/staff "$JAR_A" '{}')" "customer refused: add staff"
expect "403" "$(code PATCH "/api/staff/$STAFF_EMP" "$JAR_A" '{"is_active":false}')" "customer refused: disable staff"
expect "403" "$(code POST "/api/staff/$STAFF_EMP/password" "$JAR_A" '{"password":"Whatever123"}')" "customer refused: staff password"
expect "403" "$(code POST /api/categories "$JAR_A" '{"name":"Nope"}')" "customer refused: add category"
expect "403" "$(code PATCH "/api/categories/$CAT_ID" "$JAR_A" '{"is_active":false}')" "customer refused: hide category"
expect "403" "$(code POST /api/desserts "$JAR_A" '{}')" "customer refused: add dessert"
expect "403" "$(code POST "/api/desserts/$DESSERT_ID/sizes" "$JAR_A" '{}')" "customer refused: add size"
expect "403" "$(code PATCH "/api/sizes/$SIZE_EDIT" "$JAR_A" '{"price":1}')" "customer refused: change size"

# 24. A staff member is refused on the admin-only routes
expect "403" "$(code GET /api/staff "$JAR_D")" "staff refused: staff list"
expect "403" "$(code POST /api/staff "$JAR_D" '{}')" "staff refused: add staff"
expect "403" "$(code PATCH "/api/staff/$STAFF_EMP" "$JAR_D" '{"is_active":false}')" "staff refused: disable staff"
expect "403" "$(code POST "/api/staff/$STAFF_EMP/password" "$JAR_D" '{"password":"Whatever123"}')" "staff refused: staff password"
expect "403" "$(code POST "/api/orders/$ORDER_ID/refunds" "$JAR_D" '{"amount":1,"method":"cash"}')" "staff refused: refunds"
expect "403" "$(code POST /api/categories "$JAR_D" '{"name":"Nope"}')" "staff refused: add category"
expect "403" "$(code PATCH "/api/categories/$CAT_ID" "$JAR_D" '{"is_active":false}')" "staff refused: hide category"
expect "403" "$(code POST /api/desserts "$JAR_D" '{}')" "staff refused: add dessert"
expect "403" "$(code POST "/api/desserts/$DESSERT_ID/sizes" "$JAR_D" '{}')" "staff refused: add size"
expect "403" "$(code PATCH "/api/sizes/$SIZE_EDIT" "$JAR_D" '{"price":1}')" "staff refused: change size"
expect "200" "$(code GET /api/customers "$JAR_D")" "staff may read the customers"

# 25. Ingredients: add, edit, refuse a duplicate and a bad unit
expect "201" "$(code POST /api/ingredients "$JAR_D" '{"name":"Smoke Flour","unit":"g","reorder_level":2}')" "staff adds an ingredient"
ING1="$(field 'd.ingredient_id')"
expect "409" "$(code POST /api/ingredients "$JAR_D" '{"name":"Smoke Flour","unit":"g","reorder_level":1}')" "a duplicate ingredient name is refused"
expect "400" "$(code POST /api/ingredients "$JAR_D" '{"name":"Smoke Bad","unit":"cups","reorder_level":1}')" "a unit outside the list is refused"
expect "400" "$(code POST /api/ingredients "$JAR_D" '{"name":"Smoke Bad","unit":"g","reorder_level":-1}')" "a negative reorder level is refused"
expect "201" "$(code POST /api/ingredients "$JAR_D" '{"name":"Smoke Milk","unit":"ml","reorder_level":0}')" "staff adds a second ingredient"
ING2="$(field 'd.ingredient_id')"
expect "200" "$(code GET /api/ingredients "$JAR_D")" "staff lists the ingredients"
expect "true" "$(field "d.length >= 2")" "the list has the new ingredients"
expect "0" "$(field "Number(d.find(i => i.ingredient_id === $ING1).stock)")" "a new ingredient has no stock"
expect "true" "$(field "d.find(i => i.ingredient_id === $ING1).low")" "stock of 0 is at or under the reorder level"
expect "200" "$(code PATCH "/api/ingredients/$ING1" "$JAR_D" '{"name":"Smoke Flour Prime","unit":"g","reorder_level":5}')" "staff edits an ingredient"
expect "5" "$(sql "SELECT CAST(reorder_level AS SIGNED) FROM ingredient WHERE ingredient_id = $ING1")" "the new reorder level is saved"
expect "g" "$(sql "SELECT unit FROM ingredient WHERE ingredient_id = $ING1")" "the new unit is saved"
expect "200" "$(code GET /api/ingredients "$JAR_D")" "re-read the ingredients"
expect "true" "$(field "d.find(i => i.ingredient_id === $ING1).name === 'Smoke Flour Prime'")" "the new name is shown"
expect "200" "$(code PATCH "/api/ingredients/$ING2" "$JAR_D" '{"is_active":false}')" "staff sets an ingredient inactive"
expect "0" "$(sql "SELECT is_active FROM ingredient WHERE ingredient_id = $ING2")" "the ingredient is inactive, not deleted"
expect "200" "$(code PATCH "/api/ingredients/$ING2" "$JAR_D" '{"is_active":true}')" "staff sets the ingredient active again"

# 26. Allergens on an ingredient, and the recipe of a dessert
expect "201" "$(code POST /api/allergens "$JAR_D" '{"name":"Smoke Nut"}')" "staff adds an allergen"
AL1="$(field 'd.allergen_id')"
expect "409" "$(code POST /api/allergens "$JAR_D" '{"name":"Smoke Nut"}')" "a duplicate allergen is refused"
expect "201" "$(code POST /api/allergens "$JAR_D" '{"name":"Smoke Seed"}')" "staff adds a second allergen"
AL2="$(field 'd.allergen_id')"
expect "200" "$(code GET /api/allergens "$JAR_D")" "staff lists the allergens"
expect "200" "$(code POST "/api/ingredients/$ING2/allergens" "$JAR_D" "{\"allergen_id\":$AL1,\"kind\":\"contains\"}")" "an allergen is set as contains"
expect "200" "$(code POST "/api/ingredients/$ING1/allergens" "$JAR_D" "{\"allergen_id\":$AL2,\"kind\":\"may_contain\"}")" "an allergen is set as may contain"
expect "1" "$(sql "SELECT COUNT(*) FROM ingredient_allergen WHERE ingredient_id = $ING2 AND allergen_id = $AL1 AND kind = 'contains'")" "the contains link is saved"
expect "201" "$(code POST "/api/desserts/$DESSERT_ID/recipe" "$JAR_D" "{\"ingredient_id\":$ING1,\"quantity\":100}")" "staff adds a recipe line"
expect "201" "$(code POST "/api/desserts/$DESSERT_ID/recipe" "$JAR_D" "{\"ingredient_id\":$ING2,\"quantity\":50}")" "staff adds a second recipe line"
expect "400" "$(code POST "/api/desserts/$DESSERT_ID/recipe" "$JAR_D" "{\"ingredient_id\":$ING1,\"quantity\":0}")" "a recipe quantity of 0 is refused"
expect "400" "$(code POST "/api/desserts/$DESSERT_ID/recipe" "$JAR_D" "{\"ingredient_id\":$ING1,\"quantity\":-5}")" "a negative recipe quantity is refused"
expect "200" "$(code GET "/api/desserts/$DESSERT_ID/recipe" "$JAR_D")" "staff reads the recipe"
expect "2" "$(field 'd.items.length')" "the recipe has both lines"
expect "Smoke Nut" "$(field 'd.allergens.contains.join(",")')" "the dessert contains Smoke Nut through its recipe"
expect "Smoke Seed" "$(field 'd.allergens.may_contain.join(",")')" "the dessert may contain Smoke Seed through its recipe"
expect "0.00" "$(field 'Number(d.recipe_cost).toFixed(2)')" "the recipe costs 0 while no unit cost is set"
expect "200" "$(code PATCH "/api/desserts/$DESSERT_ID/recipe/$ING1" "$JAR_D" '{"quantity":120}')" "staff changes a recipe quantity"
expect "120.000" "$(sql "SELECT quantity FROM recipe_item WHERE dessert_id = $DESSERT_ID AND ingredient_id = $ING1")" "the new recipe quantity is saved"
expect "200" "$(code DELETE "/api/desserts/$DESSERT_ID/recipe/$ING1" "$JAR_D")" "staff removes a recipe line"
expect "1" "$(sql "SELECT COUNT(*) FROM recipe_item WHERE dessert_id = $DESSERT_ID")" "one recipe line is left"
expect "201" "$(code POST "/api/desserts/$DESSERT_ID/recipe" "$JAR_D" "{\"ingredient_id\":$ING1,\"quantity\":100}")" "staff adds the line back"

# The dessert goes on the menu only after the owner confirms the allergens
expect "400" "$(code PUT "/api/desserts/$DESSERT_ID" "$JAR_C" '{"is_available":true}')" "a dessert without a confirmed allergen list cannot go on the menu"
expect "200" "$(code POST "/api/desserts/$DESSERT_ID/allergen-check" "$JAR_C")" "admin confirms the allergen list"
expect "200" "$(code PUT "/api/desserts/$DESSERT_ID" "$JAR_C" '{"is_available":true}')" "a confirmed dessert goes on the menu"
expect "200" "$(code GET /api/menu "$JAR_A")" "a customer reads the menu"
expect "Smoke Nut" "$(field "d.flatMap(c => c.desserts).find(x => x.name === 'Smoke Edit Cake').allergens.contains.join(',')")" "a customer sees the allergens before ordering"
expect "Smoke Seed" "$(field "d.flatMap(c => c.desserts).find(x => x.name === 'Smoke Edit Cake').allergens.may_contain.join(',')")" "a customer sees the may contain line"

# 27. Stock: every reason, the wrong reason, and going below 0
expect "201" "$(code POST "/api/ingredients/$ING1/stock" "$JAR_D" '{"reason":"restock","quantity_change":1000,"note":"Smoke delivery"}')" "staff records a restock"
expect "201" "$(code POST "/api/ingredients/$ING1/stock" "$JAR_D" '{"reason":"waste","quantity_change":-50}')" "staff records waste"
expect "201" "$(code POST "/api/ingredients/$ING1/stock" "$JAR_D" '{"reason":"adjustment","quantity_change":-10.5}')" "staff records an adjustment"
expect "400" "$(code POST "/api/ingredients/$ING1/stock" "$JAR_D" '{"reason":"order_use","quantity_change":-1}')" "order_use is refused on the ingredient route"
expect "400" "$(code POST "/api/ingredients/$ING1/stock" "$JAR_D" '{"reason":"restock","quantity_change":0}')" "a quantity change of 0 is refused"
expect "400" "$(code POST "/api/ingredients/$ING1/stock" "$JAR_D" '{"reason":"waste","quantity_change":-99999}')" "a movement below 0 is refused"
expect "201" "$(code POST "/api/ingredients/$ING2/stock" "$JAR_D" '{"reason":"restock","quantity_change":500}')" "staff restocks the second ingredient"
expect "200" "$(code GET "/api/ingredients/$ING1/stock" "$JAR_D")" "staff reads the stock log"
expect "3" "$(field 'd.movements.length')" "the log has the three movements"
expect "939.5" "$(field 'd.stock')" "current stock is the sum of the log"
expect "$STAFF_EMP" "$(sql "SELECT logged_by FROM stock_movement WHERE ingredient_id = $ING1 ORDER BY movement_id DESC LIMIT 1")" "the movement is against the staff employee"

# 28. Drawing the stock of an order, once, and only from baking on
MINI_ID="$(sql "SELECT size_id FROM dessert_size WHERE dessert_id = $DESSERT_ID AND label = 'Mini'")"
expect "201" "$(code POST /api/orders "$JAR_D" "{\"customer_id\":$COUNTER_CUST,\"fulfillment_type\":\"pickup\",\"due_date\":\"$DUE\",\"items\":[{\"size_id\":$MINI_ID,\"quantity\":2}]}")" "staff places an order with a recipe"
STOCK_ORDER="$(field 'd.order_id')"
expect "400" "$(code POST "/api/orders/$STOCK_ORDER/use-stock" "$JAR_D")" "drawing stock for a pending order is refused"
STOCK_ORDER_VERSION="$(sql "SELECT version FROM orders WHERE order_id = $STOCK_ORDER")"
expect "200" "$(code PATCH "/api/orders/$STOCK_ORDER/status" "$JAR_D" '{"status":"baking","version":'"$STOCK_ORDER_VERSION"'}')" "staff moves the order to baking"
expect "201" "$(code POST "/api/orders/$STOCK_ORDER/use-stock" "$JAR_D")" "staff draws the order stock"
expect "2" "$(sql "SELECT COUNT(*) FROM stock_movement WHERE order_id = $STOCK_ORDER AND reason = 'order_use'")" "one movement per ingredient is written"
expect "-200.000" "$(sql "SELECT quantity_change FROM stock_movement WHERE order_id = $STOCK_ORDER AND ingredient_id = $ING1")" "the recipe is multiplied by the size and the quantity"
expect "400" "$(code POST "/api/orders/$STOCK_ORDER/use-stock" "$JAR_D")" "drawing the same order stock twice is refused"
expect "739.500" "$(sql "SELECT SUM(quantity_change) FROM stock_movement WHERE ingredient_id = $ING1")" "the stock went down by the draw"

# 29. Promo codes: each rule, and a refused rule
VALID_FROM="2020-01-01"
VALID_UNTIL="2099-12-31"
expect "201" "$(code POST /api/discounts "$JAR_C" "{\"code\":\"SMOKE10\",\"discount_type\":\"percent\",\"value\":10,\"valid_from\":\"$VALID_FROM\",\"valid_until\":\"$VALID_UNTIL\",\"max_uses\":1}")" "admin adds a percent promo code"
expect "409" "$(code POST /api/discounts "$JAR_C" "{\"code\":\"SMOKE10\",\"discount_type\":\"percent\",\"value\":10,\"valid_from\":\"$VALID_FROM\",\"valid_until\":\"$VALID_UNTIL\"}")" "a duplicate code is refused"
expect "400" "$(code POST /api/discounts "$JAR_C" "{\"code\":\"SMOKE150\",\"discount_type\":\"percent\",\"value\":150,\"valid_from\":\"$VALID_FROM\",\"valid_until\":\"$VALID_UNTIL\"}")" "a percent over 100 is refused"
expect "400" "$(code POST /api/discounts "$JAR_C" "{\"code\":\"SMOKEBAD1\",\"discount_type\":\"percent\",\"value\":10,\"valid_from\":\"$VALID_UNTIL\",\"valid_until\":\"$VALID_FROM\"}")" "valid until before valid from is refused"
expect "400" "$(code POST /api/discounts "$JAR_C" "{\"code\":\"SMOKEBAD2\",\"discount_type\":\"percent\",\"value\":10,\"valid_from\":\"$VALID_FROM\",\"valid_until\":\"$VALID_UNTIL\",\"max_uses\":0}")" "max uses of 0 is refused"
expect "400" "$(code POST /api/discounts "$JAR_C" "{\"code\":\"SMOKEBAD3\",\"discount_type\":\"free\",\"value\":10,\"valid_from\":\"$VALID_FROM\",\"valid_until\":\"$VALID_UNTIL\"}")" "an unknown discount type is refused"
expect "400" "$(code POST /api/discounts "$JAR_C" "{\"code\":\"SMOKEBAD4\",\"discount_type\":\"fixed\",\"value\":-5,\"valid_from\":\"$VALID_FROM\",\"valid_until\":\"$VALID_UNTIL\"}")" "a negative value is refused"
expect "201" "$(code POST /api/discounts "$JAR_C" "{\"code\":\"SMOKEEXP\",\"discount_type\":\"percent\",\"value\":10,\"valid_from\":\"2020-01-01\",\"valid_until\":\"2020-12-31\"}")" "admin adds an expired code"
expect "201" "$(code POST /api/discounts "$JAR_C" "{\"code\":\"SMOKE5\",\"discount_type\":\"fixed\",\"value\":5,\"valid_from\":\"$VALID_FROM\",\"valid_until\":\"$VALID_UNTIL\"}")" "admin adds a fixed code with no limit"
expect "201" "$(code POST /api/discounts "$JAR_C" "{\"code\":\"SMOKEBIG\",\"discount_type\":\"fixed\",\"value\":999999,\"valid_from\":\"$VALID_FROM\",\"valid_until\":\"$VALID_UNTIL\"}")" "admin adds a code larger than any order"
expect "200" "$(code GET /api/discounts "$JAR_C")" "admin lists the promo codes"
expect "0" "$(field "d.find(x => x.code === 'SMOKE10').uses")" "a new code has no uses"

# 30. Applying a code
expect "404" "$(code POST "/api/orders/$STOCK_ORDER/discount" "$JAR_D" '{"code":"NOSUCHCODE"}')" "an unknown code is refused"
expect "400" "$(code POST "/api/orders/$STOCK_ORDER/discount" "$JAR_D" '{"code":"SMOKEEXP"}')" "an expired code is refused"
expect "200" "$(code POST "/api/orders/$STOCK_ORDER/discount" "$JAR_D" '{"code":"SMOKE10"}')" "staff applies a code"
expect "24.00" "$(field 'Number(d.discount_amount).toFixed(2)')" "10 percent comes off the subtotal"
expect "216.00" "$(field 'Number(d.total).toFixed(2)')" "the total is recomputed with the discount"
expect "200" "$(code GET "/api/orders/$STOCK_ORDER" "$JAR_D")" "staff re-reads the order"
expect "216.00" "$(field 'Number(d.total).toFixed(2)')" "the discounted total is stored"
expect "24.00" "$(field 'Number(d.discount_amount).toFixed(2)')" "the discount amount is stored"
expect "SMOKE10" "$(field 'd.discount_note')" "the order keeps the code it used"
expect "400" "$(code POST "/api/orders/$IGNORED_ORDER/discount" "$JAR_D" '{"code":"SMOKE10"}')" "a code that has run out of uses is refused"
expect "400" "$(code POST "/api/orders/$IGNORED_ORDER/discount" "$JAR_C" '{"code":"SMOKEBIG"}')" "a code that makes the total less than 0 is refused"
expect "200" "$(code POST "/api/orders/$IGNORED_ORDER/discount" "$JAR_A" '{"code":"SMOKE5"}')" "a customer applies a code to their own order"
expect "245.00" "$(field 'Number(d.total).toFixed(2)')" "the customer sees the new total"
expect "404" "$(code POST "/api/orders/$COUNTER_ORDER/discount" "$JAR_B" '{"code":"SMOKE5"}')" "a customer cannot apply a code to another customer's order"

# 31. A customer is refused on every kitchen route
expect "403" "$(code GET /api/ingredients "$JAR_A")" "customer refused: ingredient list"
expect "403" "$(code POST /api/ingredients "$JAR_A" '{}')" "customer refused: add ingredient"
expect "403" "$(code PATCH "/api/ingredients/$ING1" "$JAR_A" '{"unit":"g"}')" "customer refused: edit ingredient"
expect "403" "$(code GET "/api/ingredients/$ING1/stock" "$JAR_A")" "customer refused: stock log"
expect "403" "$(code POST "/api/ingredients/$ING1/stock" "$JAR_A" '{"reason":"restock","quantity_change":1}')" "customer refused: add movement"
expect "403" "$(code GET /api/allergens "$JAR_A")" "customer refused: allergen list"
expect "403" "$(code POST /api/allergens "$JAR_A" '{"name":"Nope"}')" "customer refused: add allergen"
expect "403" "$(code POST "/api/ingredients/$ING1/allergens" "$JAR_A" '{}')" "customer refused: set allergen"
expect "403" "$(code GET "/api/desserts/$DESSERT_ID/recipe" "$JAR_A")" "customer refused: read recipe"
expect "403" "$(code POST "/api/desserts/$DESSERT_ID/recipe" "$JAR_A" '{}')" "customer refused: add recipe line"
expect "403" "$(code PATCH "/api/desserts/$DESSERT_ID/recipe/$ING1" "$JAR_A" '{"quantity":1}')" "customer refused: change recipe line"
expect "403" "$(code DELETE "/api/desserts/$DESSERT_ID/recipe/$ING1" "$JAR_A")" "customer refused: remove recipe line"
expect "403" "$(code POST "/api/orders/$STOCK_ORDER/use-stock" "$JAR_A")" "customer refused: draw order stock"
expect "403" "$(code GET /api/discounts "$JAR_A")" "customer refused: promo list"
expect "403" "$(code POST /api/discounts "$JAR_A" '{}')" "customer refused: add promo"
expect "403" "$(code PATCH "/api/discounts/1" "$JAR_A" '{"is_active":false}')" "customer refused: turn off promo"
expect "403" "$(code GET /api/discounts "$JAR_D")" "staff refused: promo list is admin only"
expect "403" "$(code POST /api/discounts "$JAR_D" '{}')" "staff refused: add promo is admin only"

# 32. Recipe cost from unit costs, and it never touches an order total
expect "200" "$(code GET "/api/orders/$STOCK_ORDER" "$JAR_D")" "read the order before any unit cost is set"
expect "216.00" "$(field 'Number(d.total).toFixed(2)')" "the order total before any unit cost"
expect "400" "$(code PATCH "/api/ingredients/$ING1" "$JAR_D" '{"unit_cost":-1}')" "a negative unit cost is refused"
expect "400" "$(code POST /api/ingredients "$JAR_D" '{"name":"Smoke Bad Cost","unit":"g","reorder_level":0,"unit_cost":-1}')" "a negative unit cost is refused when adding"
expect "200" "$(code PATCH "/api/ingredients/$ING1" "$JAR_D" '{"unit_cost":2.50}')" "staff sets a unit cost"
expect "2.50" "$(sql "SELECT unit_cost FROM ingredient WHERE ingredient_id = $ING1")" "the unit cost is saved"
expect "200" "$(code GET /api/ingredients "$JAR_D")" "read the ingredients with the cost"
expect "2.50" "$(field "Number(d.find(i => i.ingredient_id === $ING1).unit_cost).toFixed(2)")" "the ingredient list shows the unit cost"
expect "200" "$(code GET "/api/desserts/$DESSERT_ID/recipe" "$JAR_D")" "staff reads the recipe with its cost"
expect "true" "$(field 'd.cost_supported')" "the recipe now reports a cost"
expect "250.00" "$(field 'Number(d.recipe_cost).toFixed(2)')" "the recipe cost is quantity times unit cost"
expect "250.00" "$(field "Number(d.items.find(l => l.ingredient_id === $ING1).line_cost).toFixed(2)")" "the flour line shows its cost"
expect "true" "$(field "d.items.find(l => l.ingredient_id === $ING1).has_cost")" "a line with a unit cost has a cost"
expect "false" "$(field "d.items.find(l => l.ingredient_id === $ING2).has_cost")" "an ingredient with no unit cost has no cost yet"
expect "0.00" "$(field "Number(d.items.find(l => l.ingredient_id === $ING2).line_cost).toFixed(2)")" "a line with no cost counts as 0"
expect "250.00" "$(field "Number(d.sizes.find(s => s.label === 'Mini').cost).toFixed(2)")" "the mini cost is the recipe cost times 1"
expect "1000.00" "$(field "Number(d.sizes.find(s => s.label === 'Whole').cost).toFixed(2)")" "the whole cost is the recipe cost times 4"
expect "-130.00" "$(field "Number(d.sizes.find(s => s.label === 'Mini').margin).toFixed(2)")" "the mini margin is the price less the cost"
expect "-108.33" "$(field "Number(d.sizes.find(s => s.label === 'Mini').margin_percent).toFixed(2)")" "the margin as a percent of the price"
expect "200" "$(code GET "/api/orders/$STOCK_ORDER" "$JAR_D")" "read the order after the unit cost is set"
expect "216.00" "$(field 'Number(d.total).toFixed(2)')" "a unit cost does not change the order total"
expect "240.00" "$(sql "SELECT SUM(unit_price * quantity) FROM order_item WHERE order_id = $STOCK_ORDER")" "the items still use the size price only"

# 33. Suppliers: add, a duplicate name, edit, and who may switch one off
expect "200" "$(code GET /api/suppliers "$JAR_D")" "staff reads the suppliers"
expect "201" "$(code POST /api/suppliers "$JAR_D" '{"name":"Smoke Nuts","phone":"09001110000","notes":"Sells pecans by the bag"}')" "staff adds a supplier"
SUP1="$(field 'd.supplier_id')"
expect "400" "$(code POST /api/suppliers "$JAR_D" '{"name":"Smoke Nuts"}')" "a duplicate supplier name is refused with a 400"
expect "201" "$(code POST /api/suppliers "$JAR_C" '{"name":"Smoke Dairy"}')" "admin adds a second supplier"
SUP2="$(field 'd.supplier_id')"
expect "200" "$(code PUT "/api/suppliers/$SUP1" "$JAR_D" '{"name":"Smoke Nuts","phone":"09002220000","notes":"Delivers on Mondays"}')" "staff edits a supplier"
expect "09002220000" "$(sql "SELECT phone FROM supplier WHERE supplier_id = $SUP1")" "the new phone is saved"
expect "400" "$(code PUT "/api/suppliers/$SUP2" "$JAR_D" '{"name":"Smoke Nuts"}')" "an edit to a name already used is refused with a 400"
expect "403" "$(code PUT "/api/suppliers/$SUP1" "$JAR_D" '{"is_active":false}')" "staff cannot switch a supplier off"
expect "200" "$(code PUT "/api/suppliers/$SUP1" "$JAR_C" '{"is_active":false}')" "admin switches a supplier off"
expect "0" "$(sql "SELECT is_active FROM supplier WHERE supplier_id = $SUP1")" "the supplier is off, not deleted"
expect "1" "$(sql "SELECT COUNT(*) FROM supplier WHERE supplier_id = $SUP1")" "the supplier row is still there"
expect "200" "$(code PUT "/api/suppliers/$SUP1" "$JAR_C" '{"is_active":true}')" "admin switches the supplier on again"
expect "200" "$(code GET /api/suppliers "$JAR_D")" "staff re-reads the suppliers"
expect "true" "$(field "d.find(s => s.supplier_id === $SUP1).name === 'Smoke Nuts'")" "the supplier is in the list"
expect "0" "$(field "d.find(s => s.supplier_id === $SUP1).purchases")" "a new supplier has no purchases"

# 34. Purchases: two items, no supplier, the stock and the price per unit
expect "403" "$(code POST /api/purchases "$JAR_A" '{}')" "customer refused: record a purchase"
expect "400" "$(code POST /api/purchases "$JAR_D" '{"items":[]}')" "a purchase with no items is refused"
expect "400" "$(code POST /api/purchases "$JAR_D" "{\"items\":[{\"ingredient_id\":$ING1,\"quantity\":0,\"total_cost\":10}]}")" "a quantity of 0 is refused"
expect "400" "$(code POST /api/purchases "$JAR_D" "{\"items\":[{\"ingredient_id\":$ING1,\"quantity\":100,\"total_cost\":-1}]}")" "a negative money paid is refused"
expect "400" "$(code POST /api/purchases "$JAR_D" '{"items":[{"ingredient_id":999999,"quantity":10,"total_cost":5}]}')" "an unknown ingredient is refused"
expect "201" "$(code POST /api/ingredients "$JAR_D" '{"name":"Smoke Off","unit":"g","reorder_level":0}')" "staff adds an ingredient to switch off"
ING_OFF="$(field 'd.ingredient_id')"
expect "200" "$(code PATCH "/api/ingredients/$ING_OFF" "$JAR_D" '{"is_active":false}')" "staff switches that ingredient off"
expect "400" "$(code POST /api/purchases "$JAR_D" "{\"items\":[{\"ingredient_id\":$ING_OFF,\"quantity\":10,\"total_cost\":5}]}")" "an inactive ingredient is refused on a purchase"

expect "201" "$(code POST /api/purchases "$JAR_D" "{\"items\":[{\"ingredient_id\":$ING1,\"quantity\":1000,\"total_cost\":3000},{\"ingredient_id\":$ING2,\"quantity\":500,\"total_cost\":250}]}")" "staff records a purchase of two items with no supplier"
PUR1="$(field 'd.purchase_id')"
expect "2" "$(field 'd.item_count')" "the purchase has two items"
expect "3250.00" "$(field 'Number(d.total).toFixed(2)')" "the purchase total is the sum of its lines"
expect "1" "$(sql "SELECT COUNT(*) FROM purchase WHERE purchase_id = $PUR1 AND supplier_id IS NULL")" "the purchase has no supplier, as sent"
expect "$STAFF_EMP" "$(sql "SELECT created_by FROM purchase WHERE purchase_id = $PUR1")" "the purchase is against the staff employee"
expect "1739.500" "$(sql "SELECT SUM(quantity_change) FROM stock_movement WHERE ingredient_id = $ING1")" "the stock of the first ingredient went up by 1000"
expect "900.000" "$(sql "SELECT SUM(quantity_change) FROM stock_movement WHERE ingredient_id = $ING2")" "the stock of the second ingredient went up by 500"
expect "2" "$(sql "SELECT COUNT(*) FROM stock_movement WHERE purchase_id = $PUR1 AND reason = 'restock' AND order_id IS NULL")" "one restock movement per item, linked to the purchase"
expect "Purchase #$PUR1" "$(sql "SELECT note FROM stock_movement WHERE purchase_id = $PUR1 AND ingredient_id = $ING1")" "the movement note names the purchase"
expect "3.000000" "$(sql "SELECT total_cost / quantity FROM purchase_item WHERE purchase_id = $PUR1 AND ingredient_id = $ING1")" "the price per unit is money divided by quantity"

expect "200" "$(code GET /api/purchases "$JAR_D")" "staff lists the purchases"
expect "$PUR1" "$(field 'd[0].purchase_id')" "the newest purchase comes first"
expect "null" "$(field 'd[0].supplier_name')" "the walk-in purchase has no supplier name"
expect "2" "$(field 'd[0].items.length')" "a purchase row carries its items"
expect "3.00" "$(field "Number(d[0].items.find(i => i.ingredient_id === $ING1).price_per_unit).toFixed(2)")" "an item shows its price per use unit"
expect "g" "$(field "d[0].items.find(i => i.ingredient_id === $ING1).unit")" "an item shows the use unit"

# The price a purchase gives is the price the recipe costs with
expect "200" "$(code GET /api/ingredients "$JAR_D")" "read the ingredients after the purchase"
expect "3.00" "$(field "Number(d.find(i => i.ingredient_id === $ING1).price_per_unit).toFixed(2)")" "the ingredient price comes from the purchase"
expect "false" "$(field "d.find(i => i.ingredient_id === $ING1).no_purchase")" "a bought ingredient is not a typed price"
expect "null" "$(field "d.find(i => i.ingredient_id === $ING1).price_source.supplier_name")" "the price says it came from an unknown supplier"
expect "200" "$(code GET "/api/desserts/$DESSERT_ID/recipe" "$JAR_D")" "read the recipe after the purchase"
expect "2.50" "$(field "Number(d.items.find(l => l.ingredient_id === $ING1).manual_unit_cost).toFixed(2)")" "the typed price is kept as the fallback"
expect "0.50" "$(field "Number(d.items.find(l => l.ingredient_id === $ING2).unit_cost).toFixed(2)")" "the second ingredient's price comes from the purchase too"
expect "false" "$(field "d.items.find(l => l.ingredient_id === $ING2).no_purchase")" "a bought ingredient is not a typed price"
expect "325.00" "$(field 'Number(d.recipe_cost).toFixed(2)')" "the recipe cost changed with the purchase price"
expect "25.00" "$(field "Number(d.items.find(l => l.ingredient_id === $ING2).line_cost).toFixed(2)")" "a line with a purchase price uses it"
expect "325.00" "$(field "Number(d.sizes.find(s => s.label === 'Mini').cost).toFixed(2)")" "the mini cost follows the purchase price"
expect "-205.00" "$(field "Number(d.sizes.find(s => s.label === 'Mini').margin).toFixed(2)")" "the margin follows the purchase price"

# A second purchase from a known supplier is the price from then on
expect "201" "$(code POST /api/purchases "$JAR_D" "{\"supplier_id\":$SUP1,\"purchased_on\":\"$(date -u +%Y-%m-%d)\",\"note\":\"Smoke second buy\",\"items\":[{\"ingredient_id\":$ING1,\"quantity\":500,\"total_cost\":1000}]}")" "staff records a purchase from a supplier"
PUR2="$(field 'd.purchase_id')"
expect "200" "$(code GET "/api/purchases?supplier_id=$SUP1" "$JAR_D")" "filter the purchases by supplier"
expect "1" "$(field 'd.length')" "only that supplier's purchase is listed"
expect "Smoke Nuts" "$(field 'd[0].supplier_name')" "the purchase shows its supplier name"
expect "200" "$(code GET /api/ingredients "$JAR_D")" "read the ingredients after the second purchase"
expect "2.00" "$(field "Number(d.find(i => i.ingredient_id === $ING1).price_per_unit).toFixed(2)")" "the latest purchase sets the price"
expect "Smoke Nuts" "$(field "d.find(i => i.ingredient_id === $ING1).price_source.supplier_name")" "the price names the supplier it came from"
expect "400" "$(code GET "/api/purchases?from=not-a-date" "$JAR_D")" "a bad from date is refused"
expect "200" "$(code GET "/api/purchases?from=2000-01-01&to=2000-01-02" "$JAR_D")" "filter the purchases by date"
expect "0" "$(field 'd.length')" "no purchase is in that old range"
expect "200" "$(code GET "/api/desserts/$DESSERT_ID/recipe" "$JAR_D")" "read the recipe after the second purchase"
expect "225.00" "$(field 'Number(d.recipe_cost).toFixed(2)')" "the recipe cost follows the latest price"

# 35. Admin delete of a purchase, and the typed price as the fallback
expect "403" "$(code DELETE "/api/purchases/$PUR2" "$JAR_D")" "staff cannot delete a purchase"
expect "200" "$(code DELETE "/api/purchases/$PUR2" "$JAR_C")" "admin deletes a purchase"
expect "0" "$(sql "SELECT COUNT(*) FROM purchase WHERE purchase_id = $PUR2")" "the purchase row is gone"
expect "0" "$(sql "SELECT COUNT(*) FROM purchase_item WHERE purchase_id = $PUR2")" "its items are gone too"
expect "0" "$(sql "SELECT COUNT(*) FROM stock_movement WHERE purchase_id = $PUR2")" "the stock it added is gone too"
expect "1739.500" "$(sql "SELECT SUM(quantity_change) FROM stock_movement WHERE ingredient_id = $ING1")" "the stock of that purchase went back down"
expect "200" "$(code GET /api/ingredients "$JAR_D")" "read the ingredients after the delete"
expect "3.00" "$(field "Number(d.find(i => i.ingredient_id === $ING1).price_per_unit).toFixed(2)")" "the price goes back to the purchase that is left"
expect "200" "$(code DELETE "/api/purchases/$PUR1" "$JAR_C")" "admin deletes the last purchase"
expect "200" "$(code GET /api/ingredients "$JAR_D")" "read the ingredients with no purchase left"
expect "2.50" "$(field "Number(d.find(i => i.ingredient_id === $ING1).price_per_unit).toFixed(2)")" "the typed unit cost is the fallback"
expect "true" "$(field "d.find(i => i.ingredient_id === $ING1).no_purchase")" "the fallback says there is no purchase"
expect "0" "$(field "Number(d.find(i => i.ingredient_id === $ING2).price_per_unit)")" "an ingredient with no price at all costs 0"
expect "true" "$(field "d.find(i => i.ingredient_id === $ING2).no_purchase")" "and it says there is no purchase"
expect "739.500" "$(sql "SELECT SUM(quantity_change) FROM stock_movement WHERE ingredient_id = $ING1")" "the stock is back to what it was before any purchase"
expect "400.000" "$(sql "SELECT SUM(quantity_change) FROM stock_movement WHERE ingredient_id = $ING2")" "the second ingredient's stock is back too"
expect "0" "$(sql "SELECT COUNT(*) FROM purchase_item WHERE ingredient_id = $ING2")" "no purchase line is left for the second ingredient"
expect "200" "$(code GET "/api/desserts/$DESSERT_ID/recipe" "$JAR_D")" "read the recipe with no purchase"
expect "250.00" "$(field 'Number(d.recipe_cost).toFixed(2)')" "the recipe cost is the typed price again"
expect "404" "$(code DELETE "/api/purchases/$PUR1" "$JAR_C")" "deleting that purchase again is refused"

# 36. Allergen checks: confirm, clear, and the flag the menu shows
expect "403" "$(code GET /api/desserts "$JAR_A")" "customer refused: dessert list"
expect "403" "$(code POST "/api/desserts/$DESSERT_ID/allergen-check" "$JAR_D")" "staff refused: confirming an allergen list is admin only"
expect "403" "$(code POST "/api/desserts/$DESSERT_ID/allergen-check" "$JAR_A")" "customer refused: confirm an allergen list"
expect "403" "$(code PUT "/api/desserts/$DESSERT_ID" "$JAR_D" '{"is_available":true}')" "staff refused: put a dessert on the menu"
expect "200" "$(code GET /api/desserts "$JAR_D")" "staff reads the dessert list"
expect "true" "$(field "d.find(x => x.dessert_id === $DESSERT_ID).allergen_confirmed")" "the dessert list shows the confirmed list"
expect "$ADMIN_USER" "$(field "d.find(x => x.dessert_id === $DESSERT_ID).allergen_checked_by")" "the dessert list names who confirmed it"

# A new dessert starts off the menu and cannot be confirmed yet
expect "400" "$(code POST /api/desserts "$JAR_C" "{\"category_id\":$CAT_ID,\"name\":\"Smoke Aller Bad\",\"is_available\":true,\"sizes\":[{\"label\":\"Mini\",\"price\":10}]}")" "a new dessert cannot be added as available"
expect "201" "$(code POST /api/desserts "$JAR_C" "{\"category_id\":$CAT_ID,\"name\":\"Smoke Aller Cake\",\"sizes\":[{\"label\":\"Mini\",\"price\":100,\"recipe_multiplier\":1}]}")" "admin adds a dessert for the allergen checks"
DESSERT2="$(field 'd.dessert_id')"
expect "false" "$(field 'd.is_available')" "the new dessert starts off the menu"
expect "false" "$(field 'd.allergen_confirmed')" "the new dessert has no confirmation"
expect "400" "$(code PUT "/api/desserts/$DESSERT2" "$JAR_C" '{"is_available":true}')" "the new dessert cannot go on the menu"
expect "400" "$(code POST "/api/desserts/$DESSERT2/allergen-check" "$JAR_C")" "confirming without a recipe is refused"
expect "Add the ingredients first, then confirm the allergens." "$(field 'd.error')" "the refusal says to add the ingredients first"
expect "200" "$(code GET /api/desserts "$JAR_D")" "staff reads the dessert list again"
expect "false" "$(field "d.find(x => x.dessert_id === $DESSERT2).has_recipe")" "the new dessert has no recipe yet"
expect "false" "$(field "d.find(x => x.dessert_id === $DESSERT2).allergen_confirmed")" "the new dessert is not confirmed"

# With a recipe and a confirmation it goes on the menu
expect "201" "$(code POST "/api/desserts/$DESSERT2/recipe" "$JAR_D" "{\"ingredient_id\":$ING1,\"quantity\":100}")" "staff adds a recipe line to the new dessert"
expect "200" "$(code POST "/api/desserts/$DESSERT2/allergen-check" "$JAR_C")" "admin confirms the new dessert"
expect "true" "$(field 'd.allergen_confirmed')" "the confirmation is returned"
expect "Smoke Seed" "$(field 'd.allergens.may_contain.join(",")')" "the confirmed list comes from the recipe"
expect "200" "$(code GET /api/desserts "$JAR_D")" "staff reads the dessert list after the confirm"
expect "true" "$(field "d.find(x => x.dessert_id === $DESSERT2).allergen_confirmed")" "the dessert list shows the confirmation"
expect "true" "$(field "d.find(x => x.dessert_id === $DESSERT2).allergen_checked_at !== null")" "the dessert list carries the time of the check"
expect "200" "$(code PUT "/api/desserts/$DESSERT2" "$JAR_C" '{"is_available":true}')" "the confirmed dessert goes on the menu"
expect "200" "$(code GET /api/menu "$JAR_A")" "customer reads the menu with the new dessert"
expect "true" "$(field "d.flatMap(c => c.desserts).find(x => x.name === 'Smoke Aller Cake').allergen_confirmed")" "the customer menu says the list is confirmed"
expect "Smoke Seed" "$(field "d.flatMap(c => c.desserts).find(x => x.name === 'Smoke Aller Cake').allergens.may_contain.join(',')")" "the customer menu lists those allergens"

# A recipe change clears the confirmation and blocks the menu again
expect "200" "$(code PATCH "/api/desserts/$DESSERT2/recipe/$ING1" "$JAR_D" '{"quantity":150}')" "staff changes the recipe of the new dessert"
expect "false" "$(field 'd.allergen_confirmed')" "the recipe change reports the check as cleared"
expect "200" "$(code GET /api/desserts "$JAR_D")" "staff reads the dessert list after the recipe change"
expect "false" "$(field "d.find(x => x.dessert_id === $DESSERT2).allergen_confirmed")" "the recipe change cleared the confirmation"
expect "200" "$(code PUT "/api/desserts/$DESSERT2" "$JAR_C" '{"is_available":false}')" "taking a dessert off the menu is always allowed"
expect "400" "$(code PUT "/api/desserts/$DESSERT2" "$JAR_C" '{"is_available":true}')" "the dessert cannot go back on the menu"
SIZE2="$(sql "SELECT size_id FROM dessert_size WHERE dessert_id = $DESSERT2 LIMIT 1")"
expect "200" "$(code PATCH "/api/sizes/$SIZE2" "$JAR_C" '{"is_available":false}')" "a size can always be made unavailable"
expect "400" "$(code PATCH "/api/sizes/$SIZE2" "$JAR_C" '{"is_available":true}')" "a size cannot go on the menu without the confirmation"

# An ingredient's allergens clear every dessert that uses it
expect "200" "$(code POST "/api/desserts/$DESSERT2/allergen-check" "$JAR_C")" "admin confirms the new dessert again"
expect "200" "$(code POST "/api/desserts/$DESSERT_ID/allergen-check" "$JAR_C")" "admin confirms the other dessert again"
expect "200" "$(code POST "/api/ingredients/$ING1/allergens" "$JAR_D" "{\"allergen_id\":$AL1,\"kind\":\"contains\"}")" "staff adds an allergen to the shared ingredient"
expect "Smoke Aller Cake,Smoke Edit Cake" "$(field 'd.cleared_desserts.sort().join(",")')" "the response names every dessert whose check it cleared"
expect "200" "$(code GET /api/desserts "$JAR_D")" "staff reads the dessert list after the allergen change"
expect "false" "$(field "d.find(x => x.dessert_id === $DESSERT2).allergen_confirmed")" "the allergen change cleared the new dessert"
expect "false" "$(field "d.find(x => x.dessert_id === $DESSERT_ID).allergen_confirmed")" "the allergen change cleared the other dessert too"
expect "200" "$(code GET /api/menu "$JAR_A")" "customer reads the menu after the allergen change"
expect "false" "$(field "d.flatMap(c => c.desserts).find(x => x.name === 'Smoke Edit Cake').allergen_confirmed")" "the customer menu reports the cleared check"
expect "200" "$(code DELETE "/api/ingredients/$ING1/allergens/$AL1" "$JAR_D")" "staff removes that allergen again"
expect "0" "$(field 'd.cleared_desserts.length')" "a change that clears nothing names no dessert"
expect "200" "$(code POST "/api/desserts/$DESSERT2/allergen-check" "$JAR_C")" "admin confirms the new dessert one more time"
expect "200" "$(code DELETE "/api/ingredients/$ING1/allergens/$AL2" "$JAR_D")" "staff removes another allergen from the ingredient"
expect "true" "$(field "d.cleared_desserts.includes('Smoke Aller Cake')")" "removing an allergen names the dessert it cleared"

# 37. Status history fields, the allergen snapshot and the version lock

# A throwaway dessert with one known allergen, so the order line has a list
# to copy and we can change it afterwards without touching the other rows.
sql "DELETE FROM ingredient_allergen WHERE ingredient_id = $ING1 AND allergen_id = $AL1" >/dev/null
sql "INSERT INTO ingredient_allergen (ingredient_id, allergen_id, kind)
     VALUES ($ING1, $AL1, 'contains')" >/dev/null
ALLER_NAME="$(sql "SELECT name FROM allergen WHERE allergen_id = $AL1")"
SNAP_DESSERT="$(sql "INSERT INTO dessert (category_id, name, description, lead_time_days, is_available)
  SELECT category_id, 'Smoke Snap Cake', 'Snapshot check', 0, 1
  FROM dessert WHERE dessert_id = $DESSERT_ID; SELECT LAST_INSERT_ID();")"
SNAP_SIZE="$(sql "INSERT INTO dessert_size (dessert_id, label, price, recipe_multiplier)
  VALUES ($SNAP_DESSERT, 'Mini', 100, 1); SELECT LAST_INSERT_ID();")"
sql "INSERT INTO recipe_item (dessert_id, ingredient_id, quantity)
     VALUES ($SNAP_DESSERT, $ING1, 100)" >/dev/null

expect "201" "$(code POST /api/orders "$JAR_A" "{\"fulfillment_type\":\"pickup\",\"due_date\":\"$DUE\",\"items\":[{\"size_id\":$SNAP_SIZE,\"quantity\":1}]}")" "a customer places an order for the history checks"
H_ORDER="$(field 'd.order_id')"
expect "0" "$(sql "SELECT version FROM orders WHERE order_id = $H_ORDER")" "a new order starts at version 0"

expect "200" "$(code GET "/api/orders/$H_ORDER" "$JAR_D")" "staff reads the order for the history checks"
expect "true" "$(field 'd.items[0].allergens.length > 0')" "the order line carries an allergen snapshot"
expect "true" "$(field 'd.items[0].allergens.every(a => !!a.name && (a.kind === "contains" || a.kind === "may_contain"))')" "each snapshot entry keeps a name and a kind"
expect "true" "$(field "d.items[0].allergens.some(a => a.name === '$ALLER_NAME' && a.kind === 'contains')")" "the snapshot names the allergen the dessert had"
SNAP_JSON="$(field 'JSON.stringify(d.items[0].allergens)')"

# A status change with a note writes every history field
H_VERSION="$(sql "SELECT version FROM orders WHERE order_id = $H_ORDER")"
expect "200" "$(code PATCH "/api/orders/$H_ORDER/status" "$JAR_D" "{\"status\":\"baking\",\"version\":$H_VERSION,\"note\":\"Oven is free at nine\"}")" "staff changes the status with a note"
expect "1" "$(sql "SELECT version FROM orders WHERE order_id = $H_ORDER")" "the change moved the version on"
expect "pending" "$(sql "SELECT from_status FROM order_status_history WHERE order_id = $H_ORDER ORDER BY history_id DESC LIMIT 1")" "the history keeps the status it came from"
expect "baking" "$(sql "SELECT to_status FROM order_status_history WHERE order_id = $H_ORDER ORDER BY history_id DESC LIMIT 1")" "the history keeps the status it went to"
expect "Oven is free at nine" "$(sql "SELECT note FROM order_status_history WHERE order_id = $H_ORDER ORDER BY history_id DESC LIMIT 1")" "the history keeps the note"
expect "$STAFF_EMP" "$(sql "SELECT employee_id FROM order_status_history WHERE order_id = $H_ORDER ORDER BY history_id DESC LIMIT 1")" "the history keeps the employee"
expect "$STAFF_UID" "$(sql "SELECT changed_by FROM order_status_history WHERE order_id = $H_ORDER ORDER BY history_id DESC LIMIT 1")" "the history keeps the account"

expect "200" "$(code GET "/api/orders/$H_ORDER" "$JAR_D")" "staff reads the order after the change"
expect "Oven is free at nine" "$(field 'd.history[d.history.length - 1].note')" "the order detail carries the note"
expect "true" "$(field '!!d.history[d.history.length - 1].employee_first')" "the order detail names the employee"
expect "pending" "$(field 'd.history[d.history.length - 1].from_status')" "the order detail carries the old status"

# A stale version is refused and writes nothing; a fresh one goes through
expect "409" "$(code PATCH "/api/orders/$H_ORDER/status" "$JAR_D" "{\"status\":\"ready\",\"version\":$H_VERSION}")" "a stale version gets 409"
expect "Someone else changed this order. Reload the page and try again." "$(field 'd.error')" "the 409 says what to do"
expect "baking" "$(sql "SELECT status FROM orders WHERE order_id = $H_ORDER")" "the refused change wrote nothing"
expect "200" "$(code PATCH "/api/orders/$H_ORDER/status" "$JAR_D" '{"status":"ready","version":1}')" "a fresh version goes through"
expect "2" "$(sql "SELECT version FROM orders WHERE order_id = $H_ORDER")" "the second change moved the version again"
expect "400" "$(code PATCH "/api/orders/$H_ORDER/status" "$JAR_D" '{"status":"completed"}')" "a status change without a version is refused"
expect "Send the version of the order you loaded" "$(field 'd.error')" "the refusal asks for the version"

# A recipe and allergen change after the sale must not rewrite the snapshot
expect "201" "$(code POST "/api/desserts/$SNAP_DESSERT/recipe" "$JAR_D" "{\"ingredient_id\":$ING2,\"quantity\":10}")" "a recipe line is added after the sale"
sql "UPDATE ingredient_allergen SET kind = 'may_contain'
     WHERE ingredient_id = $ING1 AND allergen_id = $AL1" >/dev/null
expect "200" "$(code GET "/api/orders/$H_ORDER" "$JAR_D")" "staff reads the order after the recipe change"
expect "$SNAP_JSON" "$(field 'JSON.stringify(d.items[0].allergens)')" "the allergen snapshot does not change after the recipe change"
expect "may_contain" "$(sql "SELECT kind FROM ingredient_allergen WHERE ingredient_id = $ING1 AND allergen_id = $AL1")" "the ingredient really changed after the sale"
# The order points at the size, so it goes first (its items go with it).
sql "DELETE FROM orders WHERE order_id = $H_ORDER" >/dev/null
sql "DELETE FROM dessert_size WHERE dessert_id = $SNAP_DESSERT" >/dev/null
sql "DELETE FROM dessert WHERE dessert_id = $SNAP_DESSERT" >/dev/null
sql "DELETE FROM ingredient_allergen WHERE ingredient_id = $ING1 AND allergen_id = $AL1" >/dev/null
expect "0" "$(sql "SELECT COUNT(*) FROM dessert WHERE name = 'Smoke Snap Cake'")" "the throwaway dessert is gone"

# 38. Saved addresses, the duplicate phone warning and the refund link

# Only a customer account has saved addresses
expect "403" "$(code GET /api/my/addresses "$JAR_D")" "staff refused: saved addresses"
expect "201" "$(code POST /api/my/addresses "$JAR_A" '{"label":"Home","line":"12 Mabini St, Quezon City","is_default":true}')" "a customer saves an address and makes it the default"
ADDR_HOME="$(field 'd.address_id')"
expect "201" "$(code POST /api/my/addresses "$JAR_A" '{"label":"Work","line":"8 Aurora Blvd, Cubao"}')" "a customer saves a second address"
ADDR_WORK="$(field 'd.address_id')"
expect "200" "$(code GET /api/my/addresses "$JAR_A")" "a customer reads the address list"
# Three: the two just added, plus the address the checkout in section 7
# saved when it was typed in the delivery form.
expect "3" "$(field 'd.length')" "both new addresses are listed"
expect "1" "$(sql "SELECT COUNT(*) FROM address WHERE customer_id = (SELECT customer_id FROM customer c JOIN user_account u ON u.user_id = c.user_id WHERE u.username = '$USER_A') AND is_default = 1")" "only one address is the default"
expect "Home" "$(field 'd.find(a => a.is_default).label')" "the address the customer chose is the default"
expect "400" "$(code POST /api/my/addresses "$JAR_A" '{"label":"","line":"x"}')" "an address without a label is refused"
expect "400" "$(code POST /api/my/addresses "$JAR_A" '{"label":"Home","line":""}')" "an address without text is refused"

# A saved address reaches checkout and lands on the order as its own copy
expect "201" "$(code POST /api/orders "$JAR_A" "{\"fulfillment_type\":\"delivery\",\"address_id\":$ADDR_HOME,\"due_date\":\"$DUE\",\"items\":[{\"size_id\":$SIZE_ID,\"quantity\":1}]}")" "a customer orders with a saved address"
ADDR_ORDER="$(field 'd.order_id')"
expect "12 Mabini St, Quezon City" "$(sql "SELECT delivery_address FROM orders WHERE order_id = $ADDR_ORDER")" "the saved address is copied onto the order"
expect "404" "$(code POST /api/orders "$JAR_A" "{\"fulfillment_type\":\"delivery\",\"address_id\":999999,\"due_date\":\"$DUE\",\"items\":[{\"size_id\":$SIZE_ID,\"quantity\":1}]}")" "an address that is not on the list is refused"

# Editing the address afterwards must not rewrite the old order
expect "200" "$(code PUT "/api/my/addresses/$ADDR_HOME" "$JAR_A" '{"label":"Home","line":"99 New Street, Marikina","is_default":true}')" "the customer edits the saved address"
expect "99 New Street, Marikina" "$(sql "SELECT line FROM address WHERE address_id = $ADDR_HOME")" "the address row holds the new text"
expect "12 Mabini St, Quezon City" "$(sql "SELECT delivery_address FROM orders WHERE order_id = $ADDR_ORDER")" "the old order keeps the text it was placed with"

# A new address typed at checkout is saved to the list
expect "201" "$(code POST /api/orders "$JAR_A" "{\"fulfillment_type\":\"delivery\",\"delivery_address\":\"5 Sampaguita Lane, San Mateo\",\"address_label\":\"Condo\",\"save_address\":true,\"due_date\":\"$DUE\",\"items\":[{\"size_id\":$SIZE_ID,\"quantity\":1}]}")" "a customer orders with a new address"
ADDR_ORDER2="$(field 'd.order_id')"
expect "5 Sampaguita Lane, San Mateo" "$(sql "SELECT delivery_address FROM orders WHERE order_id = $ADDR_ORDER2")" "the typed address is on the order"
expect "1" "$(sql "SELECT COUNT(*) FROM address WHERE line = '5 Sampaguita Lane, San Mateo'")" "the typed address is saved to the list"
expect "0" "$(sql "SELECT is_default FROM address WHERE line = '5 Sampaguita Lane, San Mateo'")" "a new address is not the default unless asked"
expect "201" "$(code POST /api/orders "$JAR_A" "{\"fulfillment_type\":\"delivery\",\"delivery_address\":\"7 Narra Road, Antipolo\",\"save_address\":false,\"due_date\":\"$DUE\",\"items\":[{\"size_id\":$SIZE_ID,\"quantity\":1}]}")" "a customer can order without saving the address"
expect "0" "$(sql "SELECT COUNT(*) FROM address WHERE line = '7 Narra Road, Antipolo'")" "the unsaved address is not in the list"
expect "200" "$(code DELETE "/api/my/addresses/$ADDR_WORK" "$JAR_A")" "the customer deletes an address"
expect "0" "$(sql "SELECT COUNT(*) FROM address WHERE address_id = $ADDR_WORK")" "the address row is gone"
expect "404" "$(code DELETE "/api/my/addresses/$ADDR_WORK" "$JAR_A")" "deleting it again is refused"

# A phone already on another customer warns, but the account is still made
expect "200" "$(code POST /api/check-phone "$JAR_A" "{\"phone\":\"09171234567\"}")" "check a phone that is in use"
expect "true" "$(field 'd.in_use')" "the phone is reported as used"
expect "200" "$(code POST /api/check-phone "$JAR_A" "{\"phone\":\"09998887777\"}")" "check a phone that is free"
expect "false" "$(field 'd.in_use')" "a free phone is not reported as used"
PHONE_USER="smoke_phone_$STAMP"
expect "201" "$(code POST /api/register "$JAR_E" "{\"username\":\"$PHONE_USER\",\"password\":\"SmokePhone123\",\"last_name\":\"SmokePhone\",\"first_name\":\"Pia\",\"phone\":\"09171234567\"}")" "an account with a phone that is already used is still made"
expect "2" "$(sql "SELECT COUNT(*) FROM customer WHERE phone = '09171234567'")" "two customers now share the phone"
expect "200" "$(code POST /api/check-phone "$JAR_A" "{\"phone\":\"09171234567\"}")" "check the shared phone again"
expect "true" "$(field 'd.in_use')" "the shared phone still only warns"
sql "DELETE FROM customer WHERE phone = '09171234567' AND user_id IN
       (SELECT user_id FROM user_account WHERE username = '$PHONE_USER')" >/dev/null
sql "DELETE FROM user_account WHERE username = '$PHONE_USER'" >/dev/null

# A refund points at the payment it gives back
expect "201" "$(code POST /api/orders "$JAR_A" "{\"fulfillment_type\":\"pickup\",\"due_date\":\"$DUE\",\"items\":[{\"size_id\":$SIZE_ID,\"quantity\":1}]}")" "a customer places an order to refund"
REF_ORDER="$(field 'd.order_id')"
expect "201" "$(code POST "/api/orders/$REF_ORDER/payments" "$JAR_D" '{"amount":250,"method":"cash"}')" "staff records a payment"
REF_PAY="$(sql "SELECT payment_id FROM payment WHERE order_id = $REF_ORDER AND amount > 0 ORDER BY payment_id DESC LIMIT 1")"
expect "400" "$(code PATCH "/api/orders/$REF_ORDER/status" "$JAR_D" '{"status":"cancelled","version":0}')" "a cancel without a reason is refused"
expect "200" "$(code PATCH "/api/orders/$REF_ORDER/status" "$JAR_D" '{"status":"cancelled","version":0,"note":"Customer changed their mind"}')" "staff cancels the order with a reason"
expect "400" "$(code POST "/api/orders/$REF_ORDER/refunds" "$JAR_C" '{"amount":100,"method":"cash","reversal_of":999999}')" "a payment from another order cannot be reversed"
expect "400" "$(code POST "/api/orders/$REF_ORDER/refunds" "$JAR_C" "{\"amount\":999,\"method\":\"cash\",\"reversal_of\":$REF_PAY}")" "a refund larger than that payment is refused"
expect "201" "$(code POST "/api/orders/$REF_ORDER/refunds" "$JAR_C" "{\"amount\":100,\"method\":\"cash\",\"reversal_of\":$REF_PAY}")" "admin refunds part of that payment"
REFUND_ROW="$(sql "SELECT payment_id FROM payment WHERE order_id = $REF_ORDER AND amount < 0 ORDER BY payment_id DESC LIMIT 1")"
expect "$REF_PAY" "$(sql "SELECT reversal_of FROM payment WHERE payment_id = $REFUND_ROW")" "the refund points at the payment it reverses"
expect "400" "$(code POST "/api/orders/$REF_ORDER/refunds" "$JAR_C" "{\"amount\":50,\"method\":\"cash\",\"reversal_of\":$REF_PAY}")" "a payment can only be given back once"
expect "200" "$(code GET "/api/orders/$REF_ORDER" "$JAR_D")" "staff reads the order with the refund"
expect "$REF_PAY" "$(field "d.payments.find(p => p.amount < 0).reversal_of")" "the order detail shows which payment the refund gives back"
expect "$REFUND_ROW" "$(field "d.payments.find(p => p.payment_id === $REF_PAY).reversed_by[0].payment_id")" "the order detail shows the payment as reversed"

# 39. A cancel puts drawn stock back, and the reason is saved
# This section makes its own dessert: the menu checks above can take the
# earlier test dessert off the menu, and this check must not depend on them.
CANCEL_DESSERT="$(sql "INSERT INTO dessert (category_id, name, description, lead_time_days, is_available)
  SELECT category_id, 'Smoke Cancel Cake', 'Cancel check', 0, 1
  FROM dessert WHERE dessert_id = $DESSERT_ID; SELECT LAST_INSERT_ID();")"
CANCEL_SIZE="$(sql "INSERT INTO dessert_size (dessert_id, label, price, recipe_multiplier)
  VALUES ($CANCEL_DESSERT, 'Mini', 100, 1); SELECT LAST_INSERT_ID();")"
sql "INSERT INTO recipe_item (dessert_id, ingredient_id, quantity)
     VALUES ($CANCEL_DESSERT, $ING1, 100)" >/dev/null
STOCK_BEFORE_CANCEL="$(sql "SELECT SUM(quantity_change) FROM stock_movement WHERE ingredient_id = $ING1")"
expect "201" "$(code POST /api/orders "$JAR_D" "{\"customer_id\":$COUNTER_CUST,\"fulfillment_type\":\"pickup\",\"due_date\":\"$DUE\",\"items\":[{\"size_id\":$CANCEL_SIZE,\"quantity\":1}]}")" "staff places an order to cancel"
CANCEL_ORDER="$(field 'd.order_id')"
CANCEL_VERSION="$(sql "SELECT version FROM orders WHERE order_id = $CANCEL_ORDER")"
expect "200" "$(code PATCH "/api/orders/$CANCEL_ORDER/status" "$JAR_D" '{"status":"baking","version":'"$CANCEL_VERSION"'}')" "the order goes to baking"
expect "201" "$(code POST "/api/orders/$CANCEL_ORDER/use-stock" "$JAR_D")" "the stock is drawn"
STOCK_AFTER_DRAW="$(sql "SELECT SUM(quantity_change) FROM stock_movement WHERE ingredient_id = $ING1")"
expect "0" "$(sql "SELECT COUNT(*) FROM stock_movement WHERE ingredient_id = $ING1 AND note LIKE 'Order #$CANCEL_ORDER cancelled%'")" "nothing is put back before the cancel"
expect "400" "$(code PATCH "/api/orders/$CANCEL_ORDER/status" "$JAR_D" '{"status":"cancelled","version":1}')" "a cancel without a reason is refused"
CANCEL_VERSION="$(sql "SELECT version FROM orders WHERE order_id = $CANCEL_ORDER")"
expect "200" "$(code PATCH "/api/orders/$CANCEL_ORDER/status" "$JAR_D" '{"status":"cancelled","version":'"$CANCEL_VERSION"',"note":"Party moved to next week"}')" "a cancel with a reason is accepted"
expect "1" "$(sql "SELECT COUNT(*) FROM order_status_history WHERE order_id = $CANCEL_ORDER AND status = 'cancelled' AND note = 'Party moved to next week' AND employee_id = $STAFF_EMP")" "the reason and the employee are in the history"
expect "$STOCK_BEFORE_CANCEL" "$(sql "SELECT SUM(quantity_change) FROM stock_movement WHERE ingredient_id = $ING1")" "the drawn stock is back where it was"
expect "1" "$(sql "SELECT COUNT(*) FROM stock_movement WHERE ingredient_id = $ING1 AND reason = 'adjustment' AND note LIKE 'Order #$CANCEL_ORDER cancelled%'")" "the put-back is in the log with the order number"
[ "$STOCK_AFTER_DRAW" != "$STOCK_BEFORE_CANCEL" ] || fail "the draw did not change the stock"
# This section's own rows go again: the draw rows point at the order.
sql "DELETE FROM stock_movement WHERE order_id = $CANCEL_ORDER" >/dev/null
sql "DELETE FROM stock_movement WHERE note LIKE 'Order #$CANCEL_ORDER cancelled%'" >/dev/null
sql "DELETE FROM orders WHERE order_id = $CANCEL_ORDER" >/dev/null
sql "DELETE FROM dessert_size WHERE dessert_id = $CANCEL_DESSERT" >/dev/null
sql "DELETE FROM dessert WHERE dessert_id = $CANCEL_DESSERT" >/dev/null

# 40. Clean up the test rows
cleanup_data
pass "test data removed from the database"

if [ "$FAILED" -ne 0 ]; then
  say ""
  say "SMOKE TEST FAILED"
  exit 1
fi

say ""
say "SMOKE TEST PASSED"
