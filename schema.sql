CREATE DATABASE dessert_order;

CREATE TABLE user_account (
  user_id INT AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(50) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  role VARCHAR(10) NOT NULL DEFAULT 'staff',
  CHECK (role IN ('admin', 'staff'))
);

CREATE TABLE customer (
  customer_id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  phone VARCHAR(20),
  address VARCHAR(255)
);

CREATE TABLE dessert (
  dessert_id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL UNIQUE,
  price DECIMAL(10,2) NOT NULL
);

CREATE TABLE orders (
  order_id INT AUTO_INCREMENT PRIMARY KEY,
  customer_id INT NOT NULL,
  user_id INT NOT NULL,
  due_date DATETIME NOT NULL,
  status VARCHAR(15) NOT NULL DEFAULT 'pending',
  fulfillment_type VARCHAR(10) NOT NULL DEFAULT 'pickup',
  delivery_address VARCHAR(255),
  delivery_fee DECIMAL(10,2) NOT NULL DEFAULT 0,
  subtotal DECIMAL(10,2) NOT NULL,
  discount_amount DECIMAL(10,2) NOT NULL DEFAULT 0,
  discount_note VARCHAR(255),
  total DECIMAL(10,2) NOT NULL,
  FOREIGN KEY (customer_id) REFERENCES customer(customer_id),
  FOREIGN KEY (user_id) REFERENCES user_account(user_id)
);

CREATE TABLE order_item (
  order_id INT NOT NULL,
  dessert_id INT NOT NULL,
  quantity INT NOT NULL,
  unit_price DECIMAL(10,2) NOT NULL,
  PRIMARY KEY (order_id, dessert_id),
  FOREIGN KEY (order_id) REFERENCES orders(order_id),
  FOREIGN KEY (dessert_id) REFERENCES dessert(dessert_id),
  CHECK (quantity >= 1)
);

CREATE TABLE payment (
  payment_id INT AUTO_INCREMENT PRIMARY KEY,
  order_id INT NOT NULL,
  amount DECIMAL(10,2) NOT NULL,
  payment_method VARCHAR(20),
  paid_date DATE NOT NULL,
  FOREIGN KEY (order_id) REFERENCES orders(order_id)
);