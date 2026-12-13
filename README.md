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

   This creates the database `dessert_order` and its 20 tables with a little
   starter data.

   Already have a database from an older copy of this app? Run this once
   instead of loading `schema.sql` again. It reads `schema.sql`, creates the
   tables that are missing, and adds the columns that are missing. It never
   deletes a row:

   ```
   npm install
   node scripts/upgrade-db.js
   ```

   `npm install` is only needed once in a folder that was just unzipped, and
   the `.env` file must be in the same folder as `package.json`.

   Add `--print` to see the tables and columns it found, and change nothing:

   ```
   node scripts/upgrade-db.js --print
   ```

   The smoke test stops with a plain message when the database is older than
   the app, and this is the command it names.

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

## Demo data

A fresh database has no shop in it, so `demo_data.sql` fills one in: 4
categories, 8 desserts with sizes, recipes and a confirmed allergen list, 22
ingredients, 3 suppliers, 4 purchases with their stock, a waste line and an
adjustment in the stock log, and 2 promo codes. The shop has 15 sizes with a
price, a cost and a margin. Two ingredients sit at their reorder level (cocoa
powder and ube halaya), so the stock warnings show. No orders are loaded, so
the Orders page starts on its empty state.

Load it once, straight after `schema.sql`:

```
cmd /c "mysql -u root -p dessert_order < demo_data.sql"
```

It expects a fresh, empty `dessert_order`: the starter rows from `schema.sql`
(the walk-in customer and the allergen list) are all that should be in it.
Run it twice and it fails on the unique keys. To start again, drop the
database, load `schema.sql`, then load `demo_data.sql`.

It makes three logins:

| Login | Password | Role |
| --- | --- | --- |
| `owner` | `Owner1234` | admin, employee row with job title Owner |
| `staff` | `Staff1234` | staff, employee row with job title Baker |
| `customer` | `Customer1234` | customer, profile with an address in San Mateo, Rizal |

The passwords are weak on purpose, for a local demo only. Never load this
file on a shop that real customers can reach. The passwords are not hashed in
plain text: the file holds bcrypt hashes and a comment that says how they
were made.

The smoke test passes with this data loaded.

## The pages by role

| Page | Customer | Staff | Admin |
| --- | --- | --- | --- |
| `/` menu | yes | yes | yes |
| `/cart.html`, `/my-orders.html` | yes | no | no |
| `/orders.html` orders, statuses, payments, counter orders, promo code, stock draw | no | yes | yes |
| `/ingredients.html` ingredients, allergens, stock log | no | yes | yes |
| `/recipes.html` recipes and dessert allergens | no | yes | yes |
| `/suppliers.html` suppliers | no | yes | yes |
| `/purchases.html` the purchase log | no | yes | yes |
| `/menu-admin.html` menu editing | no | no | yes |
| `/staff.html` staff accounts | no | no | yes |
| `/discounts.html` promo codes | no | no | yes |
| `/account.html` profile, saved addresses, password | yes | yes | yes |

The nav bar shows only the pages your role may use. The server refuses the
other routes with 403 as well.

### /cart.html, checkout

A customer picks pickup or delivery, and when the order is needed. For a
delivery they pick one of their saved addresses or type a new one, with a
label such as Home or Work. A typed address is saved to their list unless
they untick the box, and it becomes their default only when they tick that
box. The order stores the address text it used, so editing or deleting a
saved address never changes an old order.

### /account.html

A customer sees their profile and their saved delivery addresses: add one,
edit it, delete it, or make one the default. One address per customer is the
default, and the database enforces it. Only a customer account sees this
section.

On `/register.html`, a phone number that is already on another customer shows
a warning, "That phone number is already used by another customer", but the
account is still made. Phone is not a unique column.

### /orders.html

The order list has these filters: open, due today, overdue, unpaid, refund
owed, all. Open an order to see the customer's name, phone and address, the
items with their notes, the payments and the history. From there you move
the order through the statuses, record a payment, and (as admin) give money
back on a cancelled order. A refund names the payment it gives back: pick it
in the list, and the payments list then shows "gives back payment #3" on the
refund and "reversed by refund #5" on the payment. The page also has a form for a counter order: add
a customer who has no login, then place the order for them.

Each item also shows the allergens the dessert had when the order was
placed. That list is a copy saved on the order line, so a later recipe or
ingredient change never rewrites an old order.

Under "Change the status" you can type a short note. It goes into the
history with the move: from which status, to which status, and the employee
who did it. The Progress list shows all of that.

The page sends the version of the order it loaded. If someone else changed
the order in the meantime, the server refuses with "Someone else changed
this order. Reload the page and try again." Nothing is written, and the note
you typed stays in the box.

### /menu-admin.html

Add a category, show or hide it, add a dessert with its first size or sizes,
add one more size, and change a size's price or availability. A new dessert
starts off the menu. Each dessert shows its allergen list and whether the
owner confirmed it. "Allergens are correct" confirms the list for that
dessert. "Put on the menu" and "Take off the menu" switch the whole dessert.
A dessert goes on the menu only when it has a recipe and a confirmed
allergen list; the page shows the server's plain message when it is refused.

### /ingredients.html

Add an ingredient with its unit, reorder level and price. The unit is the
use unit only: the small one, g, ml or pc. Recipes and stock are always in
it, so a 1 kg bag and a 500 g bag of the same thing are both bought in g.
A pack size is never stored.

The form fills the price of one use unit in two ways: type it, or type what
you paid ("I paid ₱90 for 1000 g") and let the page divide it. Under each
ingredient the page shows the price per use unit and where it came from: the
latest purchase with its supplier and date, or "typed by hand". The typed
price, `unit_cost`, is only a fallback until the first purchase.

Edit the name, unit, reorder level or typed price, and set an ingredient
inactive instead of deleting it. Stock is the sum of the stock movements, so
it is never a stored number. An ingredient at or under its reorder level is
marked REORDER NOW. Set which allergens an ingredient contains or may
contain. "Show stock log" shows every movement and takes a restock, waste or
adjustment. A restock form also takes "6 packs of 150" and fills the
quantity in use units; it stores nothing about packs. Order use is never
recorded here: it comes from the order, so that `order_id` is filled only for
that reason.

### /recipes.html

Each dessert shows its base recipe: the ingredient, its amount and the unit.
Add a line, change a quantity, or remove a line. The dessert's allergens come
from these ingredients through the recipe, so the page shows
"Contains: ... · May contain: ...". Customers see the same line on the menu
before they order. Any change to a recipe line clears that dessert's allergen
confirmation, so the owner confirms it again before the dessert can go back
on the menu. The page also shows the cost of the recipe - the sum of
quantity times the price of one use unit - and, for each size, the cost
(recipe cost times `recipe_multiplier`) and the margin against the size's
price. Each line says whether its price came from purchases or was typed by
hand. A line with no price says "no cost yet" and counts as 0. The cost is
calculated every time and never stored. It never changes an order or a
stored total: an order total still comes from `dessert_size.price` and the
discount.

### /suppliers.html

Who the shop buys from: name, phone, notes, how many purchases the supplier
has, and whether it is switched on. A name is unique; a name already used is
refused with a clear message. A supplier is never deleted: an admin switches
it off, so its purchases stay. Staff see only the active suppliers in the
purchase picker.

### /purchases.html

Record what was really paid. Pick a supplier (or "unknown supplier" for a
walk-in), the date and a note, then add item rows. Each row takes an
ingredient, a quantity in its use unit and the money paid for that line,
whatever pack it came in. Under the row the page shows the price it works out
to ("₱90.00 for 900 g, so ₱0.10 / 1 g"), and the form shows the purchase
total. Saving the purchase adds the stock in the same step, as a `restock`
movement with reason `restock` and the purchase id on it. The price per use
unit is never stored: it is always `total_cost / quantity`.

The list below shows past purchases, newest first. Each one opens to show its
items and their price per unit. An admin can delete a purchase; the confirm
says that the stock it added is removed too.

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

## Allergens

Allergens are never typed on a dessert. They come from the ingredients in its
recipe, so the list is only as good as the recipe.

The owner confirms each dessert once: on `/menu-admin.html` the page shows
the allergens the dessert has now, and the button "Allergens are correct"
records that the owner looked at the list. The customer menu shows "Allergens:
..." only after that. Before it, the menu says "Allergens not confirmed yet.
Please ask before you order." in a warning line, so silence never looks like
"no allergens". A dessert with a confirmed list and no allergens says "No
allergens recorded".

Any change that could alter the list clears the confirmation: adding,
changing or removing a recipe line, or adding or removing an allergen on an
ingredient. When an ingredient's allergen changes, the ingredients page names
the desserts whose check it cleared.

A dessert cannot go on the menu without a recipe and a confirmed list. The
server refuses it with "Confirm the allergen list before this dessert goes on
the menu." Taking a dessert off the menu is always allowed.

## Check that it works

With the server running:

```
bash scripts/smoke-test.sh
```

It needs `curl` and `node`. It reads the database through
`scripts/sql-runner.js`, so it does not need the `mysql` command on the path.
It uses the `DB_*` values in `.env`. The script adds a small test dessert and its own admin and staff
logins, runs the customer path, the staff and admin paths and the kitchen
paths (ingredients, recipes, allergens, stock, promo codes, suppliers,
purchases), then removes all its test data. Point it at another server with
`BASE_URL=http://host:port`.

Use it on a fresh database: load `schema.sql` first, then start the server.

## Note on the order stock draw

"Draw stock for this order" on an order takes every dessert on the order, its
base recipe, the size multiplier and the ordered quantity, and writes a
negative `order_use` movement for each ingredient. It works only from the
baking step on, only once per order, and never lets stock go below 0.

## Units, prices and the purchase log

An ingredient has one unit, and it is the small one you use: `g`, `ml` or
`pc`. Every recipe line and every stock movement is in that unit. The shop
buys whatever pack the supplier sells - one sells pecans in a 1 kg bag,
another in a 500 g - and the pack size is never stored. On a purchase line
you type the quantity in the use unit and the money paid for the line. The
price per use unit is then `total_cost / quantity`, so both bags give a price
per g, and a purchase in pc works the same way.

The price a screen shows is the one from the most recent purchase of that
ingredient (latest purchase date, then latest purchase id). An ingredient
that has no purchase yet falls back to `ingredient.unit_cost`, the price
typed by hand, and the pages say so. Only the ingredient form writes
`unit_cost`; a recipe or a stock change never does.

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
- Every status change writes one `order_status_history` row: `changed_by`
  (the login), `employee_id` (the employee row behind that login, when there
  is one), `status` and `to_status` (the new status), `from_status` (the old
  one) and `note` (what the person typed, 255 characters at most). A
  customer can change a status too, by cancelling, and that row has no
  `employee_id`.
- `orders.version` starts at 0 and goes up by one on every write to the
  order row: a status change, a cancel, a promo code. A page sends the
  version it loaded with a status change. A different version means the page
  is stale: the server answers 409 and writes nothing. Cancel and promo code
  do not ask for the version, but they still move it on, so a stale page
  cannot change the status afterwards.
- `order_item.allergen_snapshot` holds the dessert's allergen list as it was
  when the order was placed, as JSON: `[{"name":"Milk","kind":"contains"}]`.
  The server copies it from the recipe and the ingredient allergens at that
  moment. Orders, recipes and allergen lists can change after that and the
  old order still shows what the customer was told.
- A refund is a payment row with a negative amount, written by an admin on a
  cancelled order. It is never more than what was paid.
- `payment.reversal_of` points at the payment a refund gives back, in the
  same order. The page picks the latest payment that no refund has touched
  yet, and the admin can choose another. A payment can only be given back
  once, and a refund cannot be more than that payment. The link is optional
  and is set to NULL if the original payment is ever deleted.
- `address` holds a customer's saved delivery addresses: a label, the
  address line and one default per customer (`default_owner` is the customer
  id for the default row only, with a unique key on it). Orders never read
  the address back from this table: `orders.delivery_address` is the copy the
  order was placed with.
- A counter order (staff order for a customer with no login) stores the
  staff member in `orders.handled_by`.
