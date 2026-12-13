-- =====================================================================
-- Dessert Orders: demo data
-- =====================================================================
-- WHAT THIS IS
--   One file of demo rows, so a fresh database has a shop to look at.
--   It is NOT part of schema.sql. The schema stays clean.
--
-- HOW TO RUN IT
--   Run it ONCE, straight after schema.sql, on a fresh database:
--     cmd /c "mysql -u root -p dessert_order < demo_data.sql"
--   It expects an empty dessert_order: no categories, desserts, sizes,
--   ingredients, recipes, allergens links, suppliers, purchases, stock
--   movements, promo codes or orders. Only the starter rows from
--   schema.sql are there: the walk-in customer and the allergen list.
--   Run it on a database that already has these rows and it fails on
--   the unique keys. Drop the database, reload schema.sql, then run this.
--
-- DEMO LOGINS: WEAK PASSWORDS, LOCAL USE ONLY
--   owner    / Owner1234     (admin, employee row, job title Owner)
--   staff    / Staff1234     (staff, employee row, job title Baker)
--   customer / Customer1234  (customer, profile, address in San Mateo)
--   These passwords are short and easy on purpose. Never use this file
--   on a shop that real customers can reach.
--
-- HOW THE HASHES WERE MADE
--   Not typed by hand. They were made once with bcryptjs, cost 12, the
--   same library the app uses to check a login:
--     node -e "require('bcryptjs').hash('Owner1234',12).then(console.log)"
--     node -e "require('bcryptjs').hash('Staff1234',12).then(console.log)"
--     node -e "require('bcryptjs').hash('Customer1234',12).then(console.log)"
--   Each hash below belongs to the password shown above it.
--
-- WHAT IT MAKES
--   4 categories, 8 desserts (15 sizes), 8 recipes, 22 ingredients,
--   allergen links, 3 suppliers, 4 purchases with stock, 2 extra stock
--   movements, 2 promo codes, 3 demo accounts.
--   NO ORDERS. Create those live in the app during the demo.
--
-- The hash for owner / Owner1234:
--   $2b$12$XaAAOALCGBBy5p2mG6XMYeRl30kP7JjOJFU9Cl/uPkbLpKUx0pCCK
-- The hash for staff / Staff1234:
--   $2b$12$fZCtNZiMgud3CDv1qPcRc.K8xPx8cJumLh8sHC43TrGfOK9iuBzbO
-- The hash for customer / Customer1234:
--   $2b$12$qZRd96Njz6nuNqy9B.8OnuRKKS1pUz4pkEshSSYVP3T3rU9HVtYY6
-- =====================================================================

START TRANSACTION;

-- ---------------------------------------------------------------------
-- 1. DEMO ACCOUNTS: owner, staff, customer
-- ---------------------------------------------------------------------

INSERT INTO user_account (username, password_hash, role) VALUES
  ('owner',    '$2b$12$XaAAOALCGBBy5p2mG6XMYeRl30kP7JjOJFU9Cl/uPkbLpKUx0pCCK', 'admin'),
  ('staff',    '$2b$12$fZCtNZiMgud3CDv1qPcRc.K8xPx8cJumLh8sHC43TrGfOK9iuBzbO', 'staff'),
  ('customer', '$2b$12$qZRd96Njz6nuNqy9B.8OnuRKKS1pUz4pkEshSSYVP3T3rU9HVtYY6', 'customer');

SET @owner    = (SELECT user_id FROM user_account WHERE username = 'owner');
SET @staff    = (SELECT user_id FROM user_account WHERE username = 'staff');
SET @customer = (SELECT user_id FROM user_account WHERE username = 'customer');

INSERT INTO employee (user_id, last_name, first_name, phone, job_title, hire_date) VALUES
  (@owner, 'Dela Cruz', 'Rosa', '09171230001', 'Owner', DATE_SUB(CURDATE(), INTERVAL 6 YEAR)),
  (@staff, 'Bautista', 'Lito', '09171230002', 'Baker', DATE_SUB(CURDATE(), INTERVAL 2 YEAR));

INSERT INTO customer (user_id, last_name, first_name, phone, address) VALUES
  (@customer, 'Reyes', 'Ana', '09171230003',
   '12 Sampaguita Street, Barangay Guitnang Bayan I, San Mateo, Rizal');

-- The demo customer's saved addresses: Home (the default) and Work.
SET @demo_customer = (SELECT customer_id FROM customer WHERE user_id = @customer);

INSERT INTO address (customer_id, label, line, is_default) VALUES
  (@demo_customer, 'Home', '12 Sampaguita Street, Barangay Guitnang Bayan I, San Mateo, Rizal', 1),
  (@demo_customer, 'Work', '456 M.H. Del Pilar Street, Barangay Santa Ana, San Mateo, Rizal', 0);

SET @owner_emp = (SELECT employee_id FROM employee WHERE user_id = @owner);
SET @staff_emp = (SELECT employee_id FROM employee WHERE user_id = @staff);

-- ---------------------------------------------------------------------
-- 2. MENU: 4 categories, 8 desserts, 16 sizes
-- ---------------------------------------------------------------------

INSERT INTO category (name) VALUES
  ('Cakes'), ('Pies and Tarts'), ('Rice Cakes'), ('Chilled Desserts');

INSERT INTO dessert (category_id, name, description, lead_time_days, is_available)
SELECT c.category_id, v.name, v.descr, v.lead_days, 1
FROM (
  SELECT 'Cakes'             AS cat, 'Choco Fudge Cake' AS name, 'Dark cocoa sponge under a thick fudge icing, baked to order.' AS descr, 1 AS lead_days
  UNION ALL SELECT 'Cakes',             'Ube Halaya Cake',  'Real ube halaya folded into the batter, so the crumb stays purple.', 2
  UNION ALL SELECT 'Pies and Tarts',    'Egg Pie',          'Silky custard in a flaky crust, the classic panaderya slice.', 1
  UNION ALL SELECT 'Pies and Tarts',    'Buko Pie',         'Young coconut filling, sweet and still warm from the oven.', 1
  UNION ALL SELECT 'Rice Cakes',        'Bibingka',         'Rice cake baked in banana leaf and brushed with butter.', 0
  UNION ALL SELECT 'Rice Cakes',        'Sapin-sapin',      'Layered rice cake with coconut milk and purple yam.', 1
  UNION ALL SELECT 'Chilled Desserts',  'Leche Flan',       'Steamed custard with caramel, firm and creamy.', 1
  UNION ALL SELECT 'Chilled Desserts',  'Buko Pandan',      'Chilled coconut strips in sweet pandan cream.', 0
) v
JOIN category c ON c.name = v.cat;

INSERT INTO dessert_size (dessert_id, label, price, recipe_multiplier, is_available)
SELECT d.dessert_id, v.label, v.price, v.mult, 1
FROM (
  SELECT 'Choco Fudge Cake' AS name, '6-inch' AS label, 550.00 AS price, 1.00 AS mult
  UNION ALL SELECT 'Choco Fudge Cake', '8-inch', 850.00, 2.00
  UNION ALL SELECT 'Ube Halaya Cake',  '6-inch', 620.00, 1.00
  UNION ALL SELECT 'Ube Halaya Cake',  '8-inch', 950.00, 2.00
  UNION ALL SELECT 'Egg Pie',          '8-inch', 380.00, 1.00
  UNION ALL SELECT 'Egg Pie',          '10-inch', 560.00, 1.60
  UNION ALL SELECT 'Buko Pie',         '8-inch', 400.00, 1.00
  UNION ALL SELECT 'Bibingka',         'small', 150.00, 1.00
  UNION ALL SELECT 'Bibingka',         'bilao', 480.00, 6.00
  UNION ALL SELECT 'Sapin-sapin',      'tray', 300.00, 1.00
  UNION ALL SELECT 'Sapin-sapin',      'bilao', 650.00, 5.00
  UNION ALL SELECT 'Leche Flan',       'mini', 120.00, 1.00
  UNION ALL SELECT 'Leche Flan',       'whole', 450.00, 4.00
  UNION ALL SELECT 'Buko Pandan',      'tub', 200.00, 1.00
  UNION ALL SELECT 'Buko Pandan',      'bilao', 520.00, 5.00
) v
JOIN dessert d ON d.name = v.name;

-- ---------------------------------------------------------------------
-- 3. INGREDIENTS: 22 rows, use unit only (g, ml, pc)
--    unit_cost is the fallback price for the four that are never bought.
-- ---------------------------------------------------------------------

INSERT INTO ingredient (name, unit, reorder_level, unit_cost) VALUES
  ('Flour',             'g',  8000, 0),
  ('Sugar',             'g',  4000, 0),
  ('Brown sugar',       'g',   300, 0),
  ('Butter',            'g',  1000, 0),
  ('Eggs',              'pc',   24, 0),
  ('Condensed milk',    'ml', 1500, 0),
  ('Evaporated milk',   'ml', 1500, 0),
  ('Fresh milk',        'ml', 1000, 0),
  ('All-purpose cream', 'ml',  500, 0),
  ('Ube halaya',        'g',  1100, 0),
  ('Ube extract',       'ml',   50, 0),
  ('Vanilla extract',   'ml',   50, 0.60),
  ('Baking powder',     'g',   100, 0.08),
  ('Salt',              'g',   100, 0.02),
  ('Cocoa powder',      'g',   500, 0),
  ('Buko strips',       'g',  1000, 0),
  ('Pandan extract',    'ml',   50, 0),
  ('Glutinous rice',    'g',  1500, 0),
  ('Coconut milk',      'ml', 1000, 0),
  ('Cornstarch',        'g',   100, 0.05),
  ('Graham crackers',   'g',   100, 0),
  ('Cheese',            'g',   200, 0);

-- ---------------------------------------------------------------------
-- 4. ALLERGENS: contains rows, then exactly two may_contain rows
-- ---------------------------------------------------------------------

INSERT INTO ingredient_allergen (ingredient_id, allergen_id, kind)
SELECT i.ingredient_id, a.allergen_id, 'contains'
FROM (
  SELECT 'Flour' AS ing, 'Wheat (gluten)' AS aller
  UNION ALL SELECT 'Graham crackers', 'Wheat (gluten)'
  UNION ALL SELECT 'Butter', 'Milk'
  UNION ALL SELECT 'Condensed milk', 'Milk'
  UNION ALL SELECT 'Evaporated milk', 'Milk'
  UNION ALL SELECT 'Fresh milk', 'Milk'
  UNION ALL SELECT 'All-purpose cream', 'Milk'
  UNION ALL SELECT 'Cheese', 'Milk'
  UNION ALL SELECT 'Eggs', 'Eggs'
  UNION ALL SELECT 'Ube halaya', 'Milk'
) v
JOIN ingredient i ON i.name = v.ing
JOIN allergen a ON a.name = v.aller;

-- Exactly two "may contain" rows, using the allergen list from schema.sql.
INSERT INTO ingredient_allergen (ingredient_id, allergen_id, kind)
SELECT i.ingredient_id, a.allergen_id, 'may_contain'
FROM (
  SELECT 'Cocoa powder' AS ing, 'Milk' AS aller
  UNION ALL SELECT 'Graham crackers', 'Milk'
) v
JOIN ingredient i ON i.name = v.ing
JOIN allergen a ON a.name = v.aller;

-- ---------------------------------------------------------------------
-- 5. RECIPES: 5 to 6 lines each, amounts for the base size (multiplier 1)
-- ---------------------------------------------------------------------

INSERT INTO recipe_item (dessert_id, ingredient_id, quantity)
SELECT d.dessert_id, i.ingredient_id, r.q
FROM (
  SELECT 'Choco Fudge Cake' AS dessert, 'Flour' AS ing, 250.000 AS q
  UNION ALL SELECT 'Choco Fudge Cake', 'Sugar', 300
  UNION ALL SELECT 'Choco Fudge Cake', 'Butter', 200
  UNION ALL SELECT 'Choco Fudge Cake', 'Eggs', 3
  UNION ALL SELECT 'Choco Fudge Cake', 'Cocoa powder', 60
  UNION ALL SELECT 'Choco Fudge Cake', 'Fresh milk', 200

  UNION ALL SELECT 'Ube Halaya Cake', 'Flour', 250
  UNION ALL SELECT 'Ube Halaya Cake', 'Butter', 200
  UNION ALL SELECT 'Ube Halaya Cake', 'Eggs', 3
  UNION ALL SELECT 'Ube Halaya Cake', 'Ube halaya', 400
  UNION ALL SELECT 'Ube Halaya Cake', 'Evaporated milk', 150
  UNION ALL SELECT 'Ube Halaya Cake', 'Ube extract', 20

  UNION ALL SELECT 'Egg Pie', 'Flour', 200
  UNION ALL SELECT 'Egg Pie', 'Butter', 120
  UNION ALL SELECT 'Egg Pie', 'Eggs', 4
  UNION ALL SELECT 'Egg Pie', 'Condensed milk', 250
  UNION ALL SELECT 'Egg Pie', 'Evaporated milk', 200
  UNION ALL SELECT 'Egg Pie', 'Sugar', 100

  UNION ALL SELECT 'Buko Pie', 'Flour', 220
  UNION ALL SELECT 'Buko Pie', 'Butter', 130
  UNION ALL SELECT 'Buko Pie', 'Buko strips', 400
  UNION ALL SELECT 'Buko Pie', 'Condensed milk', 200
  UNION ALL SELECT 'Buko Pie', 'Sugar', 120

  UNION ALL SELECT 'Bibingka', 'Glutinous rice', 200
  UNION ALL SELECT 'Bibingka', 'Coconut milk', 300
  UNION ALL SELECT 'Bibingka', 'Sugar', 100
  UNION ALL SELECT 'Bibingka', 'Eggs', 2
  UNION ALL SELECT 'Bibingka', 'Butter', 60

  UNION ALL SELECT 'Sapin-sapin', 'Glutinous rice', 300
  UNION ALL SELECT 'Sapin-sapin', 'Coconut milk', 300
  UNION ALL SELECT 'Sapin-sapin', 'Sugar', 150
  UNION ALL SELECT 'Sapin-sapin', 'Ube halaya', 80
  UNION ALL SELECT 'Sapin-sapin', 'Pandan extract', 6

  UNION ALL SELECT 'Leche Flan', 'Eggs', 3
  UNION ALL SELECT 'Leche Flan', 'Condensed milk', 150
  UNION ALL SELECT 'Leche Flan', 'Evaporated milk', 100
  UNION ALL SELECT 'Leche Flan', 'Sugar', 80
  UNION ALL SELECT 'Leche Flan', 'Vanilla extract', 4

  UNION ALL SELECT 'Buko Pandan', 'Buko strips', 150
  UNION ALL SELECT 'Buko Pandan', 'All-purpose cream', 150
  UNION ALL SELECT 'Buko Pandan', 'Condensed milk', 100
  UNION ALL SELECT 'Buko Pandan', 'Pandan extract', 6
  UNION ALL SELECT 'Buko Pandan', 'Graham crackers', 40
) r
JOIN dessert d ON d.name = r.dessert
JOIN ingredient i ON i.name = r.ing;

-- The owner looked at every dessert and confirmed its allergen list.
UPDATE dessert
SET allergen_checked_at = NOW(), allergen_checked_by = @owner;

-- ---------------------------------------------------------------------
-- 6. SUPPLIERS
-- ---------------------------------------------------------------------

INSERT INTO supplier (name, phone, notes) VALUES
  ('Divisoria Baking Supply', '0917-555-0101',
   'Dry goods by the sack. Cheaper on flour, but the trip takes a morning.'),
  ('Mely''s Dairy', '0917-555-0102',
   'Eggs and milk, delivered every Tuesday. Order the cream early.'),
  ('San Mateo Public Market', '0917-555-0103',
   'Wet market stalls: coconut, buko and rice. Cash only.');

SET @sup_divi   = (SELECT supplier_id FROM supplier WHERE name = 'Divisoria Baking Supply');
SET @sup_mely   = (SELECT supplier_id FROM supplier WHERE name = 'Mely''s Dairy');
SET @sup_market = (SELECT supplier_id FROM supplier WHERE name = 'San Mateo Public Market');

-- ---------------------------------------------------------------------
-- 7. PURCHASES (4) and the stock each delivery added
--    Date order tells the story: the last Divisoria trip raises flour.
-- ---------------------------------------------------------------------

-- Purchase 1: Divisoria, three weeks ago.
INSERT INTO purchase (supplier_id, purchased_on, note, created_by)
VALUES (@sup_divi, DATE_SUB(CURDATE(), INTERVAL 21 DAY),
        'Monthly dry goods run', @staff_emp);
SET @p1 = LAST_INSERT_ID();

INSERT INTO purchase_item (purchase_id, ingredient_id, quantity, total_cost)
SELECT @p1, i.ingredient_id, v.q, v.cost
FROM (
  SELECT 'Flour' AS ing, 5000 AS q, 280.00 AS cost
  UNION ALL SELECT 'Sugar', 5000, 300.00
  UNION ALL SELECT 'Butter', 2000, 420.00
  UNION ALL SELECT 'Cocoa powder', 500, 190.00
) v
JOIN ingredient i ON i.name = v.ing;

INSERT INTO stock_movement (ingredient_id, purchase_id, logged_by, quantity_change, reason, note)
SELECT pi.ingredient_id, pi.purchase_id, @staff_emp, pi.quantity, 'restock',
       CONCAT('Purchase #', pi.purchase_id)
FROM purchase_item pi
WHERE pi.purchase_id = @p1;

-- Purchase 2: Mely's Dairy, two weeks ago.
INSERT INTO purchase (supplier_id, purchased_on, note, created_by)
VALUES (@sup_mely, DATE_SUB(CURDATE(), INTERVAL 14 DAY),
        'Eggs, milk and cream for the week', @staff_emp);
SET @p2 = LAST_INSERT_ID();

INSERT INTO purchase_item (purchase_id, ingredient_id, quantity, total_cost)
SELECT @p2, i.ingredient_id, v.q, v.cost
FROM (
  SELECT 'Eggs' AS ing, 60 AS q, 480.00 AS cost
  UNION ALL SELECT 'Condensed milk', 3000, 390.00
  UNION ALL SELECT 'Evaporated milk', 3000, 330.00
  UNION ALL SELECT 'Fresh milk', 2000, 220.00
  UNION ALL SELECT 'All-purpose cream', 1000, 260.00
) v
JOIN ingredient i ON i.name = v.ing;

INSERT INTO stock_movement (ingredient_id, purchase_id, logged_by, quantity_change, reason, note)
SELECT pi.ingredient_id, pi.purchase_id, @staff_emp, pi.quantity, 'restock',
       CONCAT('Purchase #', pi.purchase_id)
FROM purchase_item pi
WHERE pi.purchase_id = @p2;

-- Purchase 3: San Mateo Public Market, one week ago.
INSERT INTO purchase (supplier_id, purchased_on, note, created_by)
VALUES (@sup_market, DATE_SUB(CURDATE(), INTERVAL 7 DAY),
        'Coconut, buko, rice and ube from the stalls', @staff_emp);
SET @p3 = LAST_INSERT_ID();

INSERT INTO purchase_item (purchase_id, ingredient_id, quantity, total_cost)
SELECT @p3, i.ingredient_id, v.q, v.cost
FROM (
  SELECT 'Buko strips' AS ing, 2000 AS q, 240.00 AS cost
  UNION ALL SELECT 'Glutinous rice', 3000, 180.00
  UNION ALL SELECT 'Coconut milk', 2000, 200.00
  UNION ALL SELECT 'Ube halaya', 1000, 350.00
  UNION ALL SELECT 'Pandan extract', 100, 90.00
) v
JOIN ingredient i ON i.name = v.ing;

INSERT INTO stock_movement (ingredient_id, purchase_id, logged_by, quantity_change, reason, note)
SELECT pi.ingredient_id, pi.purchase_id, @staff_emp, pi.quantity, 'restock',
       CONCAT('Purchase #', pi.purchase_id)
FROM purchase_item pi
WHERE pi.purchase_id = @p3;

-- Purchase 4: Divisoria again, two days ago. Flour and sugar cost more.
INSERT INTO purchase (supplier_id, purchased_on, note, created_by)
VALUES (@sup_divi, DATE_SUB(CURDATE(), INTERVAL 2 DAY),
        'Flour and sugar top-up, price went up', @staff_emp);
SET @p4 = LAST_INSERT_ID();

INSERT INTO purchase_item (purchase_id, ingredient_id, quantity, total_cost)
SELECT @p4, i.ingredient_id, v.q, v.cost
FROM (
  SELECT 'Flour' AS ing, 5000 AS q, 310.00 AS cost
  UNION ALL SELECT 'Sugar', 5000, 330.00
) v
JOIN ingredient i ON i.name = v.ing;

INSERT INTO stock_movement (ingredient_id, purchase_id, logged_by, quantity_change, reason, note)
SELECT pi.ingredient_id, pi.purchase_id, @staff_emp, pi.quantity, 'restock',
       CONCAT('Purchase #', pi.purchase_id)
FROM purchase_item pi
WHERE pi.purchase_id = @p4;

-- ---------------------------------------------------------------------
-- 8. STOCK EXTRAS: opening counts, one waste, one adjustment
--    The eight ingredients that are never bought start with counted
--    stock, so they do not all show as low. After this, exactly two
--    ingredients sit at or under their reorder level: cocoa powder and
--    ube halaya. Baking an Ube Halaya Cake makes ube halaya look short.
-- ---------------------------------------------------------------------

INSERT INTO stock_movement (ingredient_id, logged_by, quantity_change, reason, note)
SELECT i.ingredient_id, @staff_emp, v.q, 'adjustment', 'Opening count'
FROM (
  SELECT 'Brown sugar' AS ing, 400 AS q
  UNION ALL SELECT 'Ube extract', 120
  UNION ALL SELECT 'Vanilla extract', 100
  UNION ALL SELECT 'Baking powder', 250
  UNION ALL SELECT 'Salt', 300
  UNION ALL SELECT 'Cornstarch', 250
  UNION ALL SELECT 'Graham crackers', 300
  UNION ALL SELECT 'Cheese', 500
) v
JOIN ingredient i ON i.name = v.ing;

SET @flour = (SELECT ingredient_id FROM ingredient WHERE name = 'Flour');

INSERT INTO stock_movement (ingredient_id, logged_by, quantity_change, reason, note) VALUES
  (@flour, @staff_emp, -100, 'waste', 'Spilled while sifting'),
  (@flour, @staff_emp, 50, 'adjustment', 'Counted at the end of the day');

-- ---------------------------------------------------------------------
-- 9. PROMO CODES: two
-- ---------------------------------------------------------------------

INSERT INTO discount (code, discount_type, value, valid_from, valid_until, max_uses) VALUES
  ('UBE10',    'percent', 10.00, CURDATE(), DATE_ADD(CURDATE(), INTERVAL 30 DAY), 50),
  ('SWEET100', 'fixed',  100.00, CURDATE(), DATE_ADD(CURDATE(), INTERVAL 60 DAY), NULL);

COMMIT;

-- No orders are inserted. Create them live in the app during the demo,
-- so the Orders page starts on its empty state.
