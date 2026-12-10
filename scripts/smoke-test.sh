#!/usr/bin/env bash
# End-to-end check of the customer path against a running server.
# Needs: curl, node, and the mysql command. Reads DB_* from .env.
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
CNF="$(mktemp)"
FAILED=0

cleanup_files() {
  rm -f "$BODY" "$JAR_A" "$JAR_B" "$JAR_C" "$JAR_D" "$JAR_E" "$CNF"
}
trap cleanup_files EXIT

cat > "$CNF" <<EOF
[client]
host=$DB_HOST
port=$DB_PORT
user=$DB_USER
password=$DB_PASSWORD
EOF
chmod 600 "$CNF"

say() { printf '%s\n' "$*"; }
fail() { printf 'FAIL: %s\n' "$*" >&2; cat "$BODY" 2>/dev/null; printf '\n' >&2; FAILED=1; }
pass() { printf 'ok - %s\n' "$*"; }
expect() { if [ "$1" = "$2" ]; then pass "$3"; else fail "$3: expected $1, got $2"; fi; }

sql() {
  mysql --defaults-extra-file="$CNF" "$DB_NAME" -N -B -e "$1"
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
  # Stock first: it points at both the ingredient and the order.
  sql "DELETE FROM stock_movement WHERE ingredient_id IN
        (SELECT ingredient_id FROM ingredient WHERE name LIKE 'Smoke %')" >/dev/null 2>&1
  users="'$USER_A','$USER_B'"
  sql "DELETE h FROM order_status_history h JOIN orders o ON o.order_id = h.order_id
        JOIN customer c ON c.customer_id = o.customer_id
        JOIN user_account u ON u.user_id = c.user_id
        WHERE u.username IN ($users)" >/dev/null 2>&1
  sql "DELETE p FROM payment p JOIN orders o ON o.order_id = p.order_id
        JOIN customer c ON c.customer_id = o.customer_id
        JOIN user_account u ON u.user_id = c.user_id
        WHERE u.username IN ($users)" >/dev/null 2>&1
  sql "DELETE i FROM order_item i JOIN orders o ON o.order_id = i.order_id
        JOIN customer c ON c.customer_id = o.customer_id
        JOIN user_account u ON u.user_id = c.user_id
        WHERE u.username IN ($users)" >/dev/null 2>&1
  sql "DELETE o FROM orders o JOIN customer c ON c.customer_id = o.customer_id
        JOIN user_account u ON u.user_id = c.user_id
        WHERE u.username IN ($users)" >/dev/null 2>&1
  sql "DELETE c FROM customer c JOIN user_account u ON u.user_id = c.user_id
        WHERE u.username IN ($users)" >/dev/null 2>&1
  sql "DELETE FROM user_account WHERE username IN ($users)" >/dev/null 2>&1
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
                  WHERE u.username IN ($emps)" | paste -sd, -)"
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
}

say "Smoke test against $BASE (database $DB_NAME)"

# 1. Server up?
c="$(curl -s -o /dev/null -w '%{http_code}' "$BASE/login.html")"
[ "$c" = "200" ] || { say "The server is not reachable at $BASE. Start it with: npm start"; exit 1; }
pass "server answers on /login.html"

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
SIZE_ID="$(field 'd.flatMap(c => c.desserts).flatMap(x => x.sizes)[0].size_id')"
PRICE="$(field 'Number(d.flatMap(c => c.desserts).flatMap(x => x.sizes)[0].price)')"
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
expect "200" "$(code PATCH "/api/orders/$ORDER_ID2/status" "$JAR_D" '{"status":"baking"}')" "staff moves the order to baking"
expect "baking" "$(sql "SELECT status FROM orders WHERE order_id = $ORDER_ID2")" "the order is baking in the database"
expect "1" "$(sql "SELECT COUNT(*) FROM order_status_history WHERE order_id = $ORDER_ID2 AND status = 'baking' AND changed_by = $STAFF_UID")" "baking is in the history with the staff account"
expect "200" "$(code PATCH "/api/orders/$ORDER_ID2/status" "$JAR_D" '{"status":"ready"}')" "staff moves the order to ready"
expect "1" "$(sql "SELECT COUNT(*) FROM order_status_history WHERE order_id = $ORDER_ID2 AND status = 'ready'")" "ready is in the history"
expect "400" "$(code PATCH "/api/orders/$ORDER_ID2/status" "$JAR_D" '{"status":"draft"}')" "a ready order cannot go back to draft"
expect "400" "$(code PATCH "/api/orders/$ORDER_ID2/status" "$JAR_D" '{"status":"ready"}')" "the same status is refused"
expect "400" "$(code PATCH "/api/orders/$ORDER_ID/status" "$JAR_D" '{"status":"pending"}')" "a cancelled order stays cancelled"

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
expect "403" "$(code PATCH "/api/orders/$ORDER_ID2/status" "$JAR_A" '{"status":"ready"}')" "customer refused: status change"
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
expect "201" "$(code POST /api/ingredients "$JAR_D" '{"name":"Smoke Flour","unit":"kg","reorder_level":2}')" "staff adds an ingredient"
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
expect "200" "$(code PATCH "/api/orders/$STOCK_ORDER/status" "$JAR_D" '{"status":"baking"}')" "staff moves the order to baking"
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

# 33. Clean up the test rows
cleanup_data
pass "test data removed from the database"

if [ "$FAILED" -ne 0 ]; then
  say ""
  say "SMOKE TEST FAILED"
  exit 1
fi

say ""
say "SMOKE TEST PASSED"
