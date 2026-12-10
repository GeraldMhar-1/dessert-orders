-- =====================================================================
-- Dessert Orders: physical schema (MySQL 8.0.16 or newer)
-- 16 tables, created in dependency order (a table is created only
-- after every table it points to).
--
-- For a NEW, EMPTY database only. Existing database? Use the migration.
-- Want to test this file first? Change both database names below to
-- dessert_order_test, run it, and drop that database when done.
-- Check your version first with:  SELECT VERSION();
-- (CHECK rules are only enforced from MySQL 8.0.16 on.)
-- =====================================================================

CREATE DATABASE IF NOT EXISTS dessert_order
  CHARACTER SET utf8mb4;
USE dessert_order;

-- ---------------------------------------------------------------------
-- 1. PEOPLE: accounts, customers, employees
-- ---------------------------------------------------------------------

-- Everyone who can log in. The role is the three-tier permission level.
CREATE TABLE user_account (
  user_id              INT          NOT NULL AUTO_INCREMENT,
  username             VARCHAR(50)  NOT NULL,
  password_hash        VARCHAR(255) NOT NULL,
  role                 VARCHAR(10)  NOT NULL DEFAULT 'customer',
  is_active            TINYINT      NOT NULL DEFAULT 1,
  must_change_password TINYINT      NOT NULL DEFAULT 0,
  created_at           DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id),
  UNIQUE KEY uq_user_username (username),
  CONSTRAINT chk_user_role CHECK (role IN ('admin', 'staff', 'customer'))
) ENGINE=InnoDB;

-- Customer profile. user_id is optional: walk-ins have no account.
-- UNIQUE still guarantees one profile per account.
CREATE TABLE customer (
  customer_id    INT          NOT NULL AUTO_INCREMENT,
  user_id        INT          NULL,
  last_name      VARCHAR(50)  NOT NULL,
  first_name     VARCHAR(50)  NOT NULL,
  middle_initial CHAR(1)      NULL,
  phone          VARCHAR(20)  NOT NULL,
  address        VARCHAR(255) NULL,
  PRIMARY KEY (customer_id),
  UNIQUE KEY uq_customer_user (user_id),
  CONSTRAINT fk_customer_user
    FOREIGN KEY (user_id) REFERENCES user_account (user_id)
) ENGINE=InnoDB;

-- Employee profile. Not every employee needs a login (user_id optional).
-- (Named job_title, not position, to stay clear of MySQL keywords.)
CREATE TABLE employee (
  employee_id    INT         NOT NULL AUTO_INCREMENT,
  user_id        INT         NULL,
  last_name      VARCHAR(50) NOT NULL,
  first_name     VARCHAR(50) NOT NULL,
  middle_initial CHAR(1)     NULL,
  phone          VARCHAR(20) NOT NULL,
  job_title      VARCHAR(50) NOT NULL,
  hire_date      DATE        NOT NULL,
  is_active      TINYINT     NOT NULL DEFAULT 1,
  PRIMARY KEY (employee_id),
  UNIQUE KEY uq_employee_user (user_id),
  CONSTRAINT fk_employee_user
    FOREIGN KEY (user_id) REFERENCES user_account (user_id)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 2. MENU: categories, desserts, sizes
-- ---------------------------------------------------------------------

CREATE TABLE category (
  category_id INT         NOT NULL AUTO_INCREMENT,
  name        VARCHAR(50) NOT NULL,
  is_active   TINYINT     NOT NULL DEFAULT 1,
  PRIMARY KEY (category_id),
  UNIQUE KEY uq_category_name (name)
) ENGINE=InnoDB;

CREATE TABLE dessert (
  dessert_id     INT          NOT NULL AUTO_INCREMENT,
  category_id    INT          NOT NULL,
  name           VARCHAR(100) NOT NULL,
  description    VARCHAR(500) NULL,
  lead_time_days SMALLINT     NOT NULL DEFAULT 0,
  is_available   TINYINT      NOT NULL DEFAULT 1,
  PRIMARY KEY (dessert_id),
  UNIQUE KEY uq_dessert_name (name),
  CONSTRAINT fk_dessert_category
    FOREIGN KEY (category_id) REFERENCES category (category_id),
  CONSTRAINT chk_dessert_lead CHECK (lead_time_days >= 0)
) ENGINE=InnoDB;

-- What customers actually order: "Leche Flan, whole" is one size row.
-- recipe_multiplier scales the dessert's base recipe (mini 1, whole 4...).
CREATE TABLE dessert_size (
  size_id           INT           NOT NULL AUTO_INCREMENT,
  dessert_id        INT           NOT NULL,
  label             VARCHAR(30)   NOT NULL,
  price             DECIMAL(10,2) NOT NULL,
  recipe_multiplier DECIMAL(6,2)  NOT NULL DEFAULT 1.00,
  is_available      TINYINT       NOT NULL DEFAULT 1,
  PRIMARY KEY (size_id),
  UNIQUE KEY uq_size_label (dessert_id, label),
  CONSTRAINT fk_size_dessert
    FOREIGN KEY (dessert_id) REFERENCES dessert (dessert_id),
  CONSTRAINT chk_size_price CHECK (price >= 0),
  CONSTRAINT chk_size_multiplier CHECK (recipe_multiplier > 0)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 3. INGREDIENTS: recipes, allergens
-- ---------------------------------------------------------------------

-- unit_cost is the price in pesos of one unit of the ingredient, so the
-- price of one g, kg, ml, l or pc, matching the unit column. A recipe's cost
-- is calculated from it and is never stored. It never changes an order total.
CREATE TABLE ingredient (
  ingredient_id INT           NOT NULL AUTO_INCREMENT,
  name          VARCHAR(100)  NOT NULL,
  unit          VARCHAR(10)   NOT NULL,
  reorder_level DECIMAL(10,3) NOT NULL DEFAULT 0,
  unit_cost     DECIMAL(10,2) NOT NULL DEFAULT 0,
  is_active     TINYINT       NOT NULL DEFAULT 1,
  PRIMARY KEY (ingredient_id),
  UNIQUE KEY uq_ingredient_name (name),
  CONSTRAINT chk_ingredient_unit CHECK (unit IN ('g', 'kg', 'ml', 'l', 'pc')),
  CONSTRAINT chk_ingredient_reorder CHECK (reorder_level >= 0),
  CONSTRAINT chk_ingredient_cost CHECK (unit_cost >= 0)
) ENGINE=InnoDB;

-- Bridge: which ingredients a dessert uses (amount for the base recipe).
CREATE TABLE recipe_item (
  dessert_id    INT           NOT NULL,
  ingredient_id INT           NOT NULL,
  quantity      DECIMAL(10,3) NOT NULL,
  PRIMARY KEY (dessert_id, ingredient_id),
  CONSTRAINT fk_recipe_dessert
    FOREIGN KEY (dessert_id) REFERENCES dessert (dessert_id)
    ON DELETE CASCADE,
  CONSTRAINT fk_recipe_ingredient
    FOREIGN KEY (ingredient_id) REFERENCES ingredient (ingredient_id)
    ON DELETE CASCADE,
  CONSTRAINT chk_recipe_quantity CHECK (quantity > 0)
) ENGINE=InnoDB;

CREATE TABLE allergen (
  allergen_id INT         NOT NULL AUTO_INCREMENT,
  name        VARCHAR(50) NOT NULL,
  PRIMARY KEY (allergen_id),
  UNIQUE KEY uq_allergen_name (name)
) ENGINE=InnoDB;

-- Bridge: which allergens an ingredient contains (or may contain).
-- A dessert's allergens are derived through its recipe, never stored.
CREATE TABLE ingredient_allergen (
  ingredient_id INT         NOT NULL,
  allergen_id   INT         NOT NULL,
  kind          VARCHAR(12) NOT NULL DEFAULT 'contains',
  PRIMARY KEY (ingredient_id, allergen_id),
  CONSTRAINT fk_ia_ingredient
    FOREIGN KEY (ingredient_id) REFERENCES ingredient (ingredient_id)
    ON DELETE CASCADE,
  CONSTRAINT fk_ia_allergen
    FOREIGN KEY (allergen_id) REFERENCES allergen (allergen_id)
    ON DELETE CASCADE,
  CONSTRAINT chk_ia_kind CHECK (kind IN ('contains', 'may_contain'))
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 4. ORDERS: discounts, orders, items, payments, status history
-- ---------------------------------------------------------------------

-- Repeatable promo codes. One-off hand-typed discounts do not need a row
-- here: they use orders.discount_amount and discount_note only.
CREATE TABLE discount (
  discount_id   INT           NOT NULL AUTO_INCREMENT,
  code          VARCHAR(30)   NOT NULL,
  discount_type VARCHAR(10)   NOT NULL,
  value         DECIMAL(10,2) NOT NULL,
  valid_from    DATE          NOT NULL,
  valid_until   DATE          NOT NULL,
  max_uses      INT           NULL,
  is_active     TINYINT       NOT NULL DEFAULT 1,
  PRIMARY KEY (discount_id),
  UNIQUE KEY uq_discount_code (code),
  CONSTRAINT chk_discount_type CHECK (discount_type IN ('percent', 'fixed')),
  CONSTRAINT chk_discount_value
    CHECK (value >= 0 AND (discount_type = 'fixed' OR value <= 100)),
  CONSTRAINT chk_discount_dates CHECK (valid_until >= valid_from),
  CONSTRAINT chk_discount_uses CHECK (max_uses IS NULL OR max_uses > 0)
) ENGINE=InnoDB;

-- A customer places the order; an employee handles it later (nullable).
-- Totals are stored as snapshots of what was actually charged.
CREATE TABLE orders (
  order_id         INT           NOT NULL AUTO_INCREMENT,
  customer_id      INT           NOT NULL,
  handled_by       INT           NULL,
  discount_id      INT           NULL,
  created_at       DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  due_date         DATETIME      NULL,
  status           VARCHAR(15)   NOT NULL DEFAULT 'draft',
  fulfillment_type VARCHAR(10)   NOT NULL DEFAULT 'pickup',
  delivery_address VARCHAR(255)  NULL,
  delivery_fee     DECIMAL(10,2) NOT NULL DEFAULT 0,
  subtotal         DECIMAL(10,2) NOT NULL DEFAULT 0,
  discount_amount  DECIMAL(10,2) NOT NULL DEFAULT 0,
  discount_note    VARCHAR(255)  NULL,
  total            DECIMAL(10,2) NOT NULL DEFAULT 0,
  PRIMARY KEY (order_id),
  KEY idx_orders_status_due (status, due_date),
  KEY idx_orders_customer (customer_id, created_at),
  KEY idx_orders_handler (handled_by),
  KEY idx_orders_discount (discount_id),
  CONSTRAINT fk_orders_customer
    FOREIGN KEY (customer_id) REFERENCES customer (customer_id),
  CONSTRAINT fk_orders_handler
    FOREIGN KEY (handled_by) REFERENCES employee (employee_id),
  CONSTRAINT fk_orders_discount
    FOREIGN KEY (discount_id) REFERENCES discount (discount_id),
  CONSTRAINT chk_orders_status CHECK (status IN
    ('draft', 'pending', 'baking', 'ready', 'completed', 'cancelled')),
  CONSTRAINT chk_orders_fulfillment
    CHECK (fulfillment_type IN ('pickup', 'delivery')),
  CONSTRAINT chk_orders_due
    CHECK (status = 'draft' OR due_date IS NOT NULL),
  CONSTRAINT chk_orders_address
    CHECK (fulfillment_type = 'pickup' OR delivery_address IS NOT NULL),
  CONSTRAINT chk_orders_money CHECK (delivery_fee >= 0 AND subtotal >= 0
    AND discount_amount >= 0 AND total >= 0)
) ENGINE=InnoDB;

-- Bridge: what is on an order. Own key, so the same size can appear
-- twice with different notes ("Happy Birthday, Ana" / "Congrats, Ben").
-- unit_price is locked when the order is submitted.
CREATE TABLE order_item (
  order_item_id INT           NOT NULL AUTO_INCREMENT,
  order_id      INT           NOT NULL,
  size_id       INT           NOT NULL,
  quantity      INT           NOT NULL,
  unit_price    DECIMAL(10,2) NOT NULL,
  note          VARCHAR(255)  NULL,
  PRIMARY KEY (order_item_id),
  KEY idx_item_order (order_id),
  KEY idx_item_size (size_id),
  CONSTRAINT fk_item_order
    FOREIGN KEY (order_id) REFERENCES orders (order_id)
    ON DELETE CASCADE,
  CONSTRAINT fk_item_size
    FOREIGN KEY (size_id) REFERENCES dessert_size (size_id),
  CONSTRAINT chk_item_quantity CHECK (quantity >= 1),
  CONSTRAINT chk_item_price CHECK (unit_price >= 0)
) ENGINE=InnoDB;

-- Money in and out. A negative amount is a refund.
CREATE TABLE payment (
  payment_id     INT           NOT NULL AUTO_INCREMENT,
  order_id       INT           NOT NULL,
  recorded_by    INT           NOT NULL,
  amount         DECIMAL(10,2) NOT NULL,
  payment_method VARCHAR(20)   NOT NULL DEFAULT 'cash',
  paid_date      DATE          NOT NULL,
  PRIMARY KEY (payment_id),
  KEY idx_payment_order (order_id),
  KEY idx_payment_recorder (recorded_by),
  CONSTRAINT fk_payment_order
    FOREIGN KEY (order_id) REFERENCES orders (order_id),
  CONSTRAINT fk_payment_recorder
    FOREIGN KEY (recorded_by) REFERENCES employee (employee_id),
  CONSTRAINT chk_payment_amount CHECK (amount <> 0),
  CONSTRAINT chk_payment_method
    CHECK (payment_method IN ('cash', 'gcash', 'bank transfer'))
) ENGINE=InnoDB;

-- Timeline of status changes. changed_by is an ACCOUNT, because customers
-- can change statuses too (submit a draft, cancel a pending order).
CREATE TABLE order_status_history (
  history_id INT         NOT NULL AUTO_INCREMENT,
  order_id   INT         NOT NULL,
  changed_by INT         NOT NULL,
  status     VARCHAR(15) NOT NULL,
  changed_at DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (history_id),
  KEY idx_history_order (order_id, changed_at),
  KEY idx_history_user (changed_by),
  CONSTRAINT fk_history_order
    FOREIGN KEY (order_id) REFERENCES orders (order_id)
    ON DELETE CASCADE,
  CONSTRAINT fk_history_user
    FOREIGN KEY (changed_by) REFERENCES user_account (user_id),
  CONSTRAINT chk_history_status CHECK (status IN
    ('draft', 'pending', 'baking', 'ready', 'completed', 'cancelled'))
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 5. STOCK: a log of every change; current stock = SUM(quantity_change)
-- ---------------------------------------------------------------------

-- Positive = stock in (restock), negative = stock out (use, waste).
-- order_id is filled if and only if the reason is 'order_use'.
CREATE TABLE stock_movement (
  movement_id     INT           NOT NULL AUTO_INCREMENT,
  ingredient_id   INT           NOT NULL,
  order_id        INT           NULL,
  logged_by       INT           NOT NULL,
  quantity_change DECIMAL(10,3) NOT NULL,
  reason          VARCHAR(12)   NOT NULL,
  note            VARCHAR(255)  NULL,
  created_at      DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (movement_id),
  KEY idx_stock_ingredient (ingredient_id, created_at),
  KEY idx_stock_order (order_id),
  KEY idx_stock_logger (logged_by),
  CONSTRAINT fk_stock_ingredient
    FOREIGN KEY (ingredient_id) REFERENCES ingredient (ingredient_id),
  CONSTRAINT fk_stock_order
    FOREIGN KEY (order_id) REFERENCES orders (order_id),
  CONSTRAINT fk_stock_logger
    FOREIGN KEY (logged_by) REFERENCES employee (employee_id),
  CONSTRAINT chk_stock_reason
    CHECK (reason IN ('restock', 'order_use', 'waste', 'adjustment')),
  CONSTRAINT chk_stock_change CHECK (quantity_change <> 0),
  CONSTRAINT chk_stock_order_link CHECK (
    (reason = 'order_use' AND order_id IS NOT NULL) OR
    (reason <> 'order_use' AND order_id IS NULL))
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 6. STARTER DATA (optional: safe to edit or delete)
-- ---------------------------------------------------------------------

-- One shared record for anonymous counter sales.
INSERT INTO customer (user_id, last_name, first_name, phone)
VALUES (NULL, 'Walk-in', 'Customer', 'N/A');

-- Common allergen groups. Adjust to what Mom actually needs.
INSERT INTO allergen (name) VALUES
  ('Peanuts'), ('Tree nuts'), ('Milk'), ('Eggs'),
  ('Wheat (gluten)'), ('Soy'), ('Fish'), ('Shellfish');

-- The first admin account is created with create-admin.js (so the
-- password is hashed, never typed into SQL).
