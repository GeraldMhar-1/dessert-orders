# Dessert Orders

Online ordering for a small family dessert business. Customers make an
account, see the menu, put items in a cart and place a pickup or delivery
order. Staff take and move the orders and record payments. The kitchen keeps
ingredients, recipes, allergens and stock. Admin also refunds money, edits
the menu, manages staff logins and sets promo codes.

One plain `server.js` with Express and mysql2, session login, and plain
HTML pages in `public/`. No build step.

## What you need

- MySQL 8.0.16 or newer
- Node.js 18 or newer

## Run it on your machine

1. Install the packages:

   ```
   npm install
   ```

2. Make the database and load `schema.sql` (once):

   ```
   mysql -u root -p < schema.sql
   ```

   This creates the database `dessert_order` and its 16 tables with a little
   starter data.

3. Copy `.env.example` to `.env` and fill in `DB_HOST`, `DB_USER`,
   `DB_PASSWORD`, `DB_NAME` and `SESSION_SECRET`:

   ```
   cp .env.example .env
   ```

4. Make the first admin account:

   ```
   node create-admin.js owner "YourPassword8" "Maria" "Clara" "09171234567"
   ```

   Use a password of 8 characters or more. Keep the quotes around names.

5. Start the server:

   ```
   npm start
   ```

   Open http://localhost:3000

Customers can register at `/register.html` and order straight away. Login is
at `/login.html`.

## The pages by role

| Page | Customer | Staff | Admin |
| --- | --- | --- | --- |
| `/` menu | yes | yes | yes |
| `/cart.html`, `/my-orders.html` | yes | no | no |
| `/orders.html` orders, statuses, payments, counter orders, promo code, stock draw | no | yes | yes |
| `/ingredients.html` ingredients, allergens, stock log | no | yes | yes |
| `/recipes.html` recipes and dessert allergens | no | yes | yes |
| `/menu-admin.html` menu editing | no | no | yes |
| `/staff.html` staff accounts | no | no | yes |
| `/discounts.html` promo codes | no | no | yes |
| `/account.html` | yes | yes | yes |

The nav bar shows only the pages your role may use. The server refuses the
other routes with 403 as well.

### /orders.html

The order list has these filters: open, due today, overdue, unpaid, refund
owed, all. Open an order to see the customer's name, phone and address, the
items with their notes, the payments and the history. From there you move
the order through the statuses, record a payment, and (as admin) give money
back on a cancelled order. The page also has a form for a counter order: add
a customer who has no login, then place the order for them.

### /menu-admin.html

Add a category, show or hide it, add a dessert with its first size or sizes,
add one more size, and change a size's price or availability.

### /ingredients.html

Add an ingredient with its unit (g, kg, ml, l, pc), reorder level and unit
cost. The unit cost is the price in pesos of one unit, so the price of one g,
kg, ml, l or pc. Edit the name, unit, reorder level or unit cost, and set an
ingredient inactive instead of
deleting it. Stock is the sum of the stock movements, so it is never a
stored number. An ingredient at or under its reorder level is marked
REORDER NOW. Set which allergens an ingredient contains or may contain.
"Show stock log" shows every movement and takes a restock, waste or
adjustment. Order use is never recorded here: it comes from the order, so
that `order_id` is filled only for that reason.

### /recipes.html

Each dessert shows its base recipe: the ingredient, its amount and the unit.
Add a line, change a quantity, or remove a line. The dessert's allergens come
from these ingredients through the recipe, so the page shows
"Contains: ... · May contain: ...". Customers see the same line on the menu
before they order. The page also shows the cost of the recipe - the sum of
quantity times unit cost - and, for each size, the cost (recipe cost times
`recipe_multiplier`) and the margin against the size's price. A line with no
unit cost says "no cost yet" and counts as 0. The cost is calculated every
time and never stored. It never changes an order or a stored total: an order
total still comes from `dessert_size.price` and the discount.

### /discounts.html

A promo code has a code, a type (percent or fixed), a value, a first and last
valid day, an optional limit on uses, and an on/off switch. A code counts
once for each order it is put on.

On an order, staff or the customer may apply a code. The server checks the
dates, the switch and the use limit, then stores `discount_id` and
`discount_amount` and works out the total again. A code that is unknown,
expired, used up, or that would make the total less than 0 is refused.

### /staff.html

Add an employee with or without a login. A new login has the role `staff`
and must change its password at the first login. Disable or re-enable an
employee and their login together, or set a temporary password. An admin
account cannot be disabled here.

## Check that it works

With the server running:

```
bash scripts/smoke-test.sh
```

It needs `curl`, `node` and the `mysql` command. It uses the `DB_*` values in
`.env`. The script adds a small test dessert and its own admin and staff
logins, runs the customer path, the staff and admin paths and the kitchen
paths (ingredients, recipes, allergens, stock, promo codes), then removes
all its test data. Point it at another server with
`BASE_URL=http://host:port`.

Use it on a fresh database: load `schema.sql` first, then start the server.

## Note on the order stock draw

"Draw stock for this order" on an order takes every dessert on the order, its
base recipe, the size multiplier and the ordered quantity, and writes a
negative `order_use` movement for each ingredient. It works only from the
baking step on, only once per order, and never lets stock go below 0.

## Notes

- Prices, totals and the order owner are always computed on the server.
  The browser cannot set them.
- A customer sees only their own orders. Staff and admin routes answer 403
  to a customer account.
- A new staff login must change its password at first login.
- `payment.recorded_by` must point at an employee, so a payment that a
  customer records online is stored against an employee row named
  "Online Checkout" (job title `System`). The server makes that row the
  first time it is needed.
- The delivery fee is a flat value from `DELIVERY_FEE` in `.env`.
- Orders start as `pending`. A customer can cancel only while an order is
  still `pending`. Staff move an order step by step: pending, baking, ready,
  completed. A cancelled order stays cancelled.
- `order_status_history.changed_by` points at a login, because a customer can
  change a status too. Staff changes are stored with the account that made
  them. The table has no note column, so a status note is not saved.
- A refund is a payment row with a negative amount, written by an admin on a
  cancelled order. It is never more than what was paid.
- A counter order (staff order for a customer with no login) stores the
  staff member in `orders.handled_by`.
