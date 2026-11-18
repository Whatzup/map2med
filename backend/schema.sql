-- =========================================================
-- Map2Medic Complete MySQL Database Schema for Hostinger
-- Import this SQL file directly into phpMyAdmin on Hostinger
-- =========================================================

SET FOREIGN_KEY_CHECKS = 0;

DROP TABLE IF EXISTS `care_messages`;
DROP TABLE IF EXISTS `reviews`;
DROP TABLE IF EXISTS `vitals_history`;
DROP TABLE IF EXISTS `prescriptions`;
DROP TABLE IF EXISTS `tracking_updates`;
DROP TABLE IF EXISTS `booking_items`;
DROP TABLE IF EXISTS `bookings`;
DROP TABLE IF EXISTS `provider_documents`;
DROP TABLE IF EXISTS `specialists`;
DROP TABLE IF EXISTS `user_addresses`;
DROP TABLE IF EXISTS `patients`;
DROP TABLE IF EXISTS `user_logins`;
DROP TABLE IF EXISTS `users`;
DROP TABLE IF EXISTS `services`;
DROP TABLE IF EXISTS `categories`;

SET FOREIGN_KEY_CHECKS = 1;

-- 1. Users Table
CREATE TABLE `users` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `uid` VARCHAR(255) NOT NULL UNIQUE,
  `email` VARCHAR(255) NOT NULL,
  `name` VARCHAR(255) DEFAULT NULL,
  `phone` VARCHAR(100) DEFAULT NULL,
  `role` VARCHAR(50) NOT NULL DEFAULT 'patient',
  `address` TEXT DEFAULT NULL,
  `created_at` DATETIME DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. User Logins Audit Table
CREATE TABLE `user_logins` (
  `id` VARCHAR(255) PRIMARY KEY,
  `user_id` VARCHAR(255) NOT NULL,
  `email` VARCHAR(255) NOT NULL,
  `login_at` DATETIME DEFAULT CURRENT_TIMESTAMP,
  `ip_address` VARCHAR(100) DEFAULT NULL,
  `user_agent` TEXT DEFAULT NULL,
  `status` VARCHAR(50) NOT NULL DEFAULT 'success',
  FOREIGN KEY (`user_id`) REFERENCES `users` (`uid`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Patients Table
CREATE TABLE `patients` (
  `id` VARCHAR(255) PRIMARY KEY,
  `user_id` VARCHAR(255) NOT NULL UNIQUE,
  `name` VARCHAR(255) NOT NULL,
  `age` INT DEFAULT 35,
  `gender` VARCHAR(50) DEFAULT NULL,
  `phone` VARCHAR(100) DEFAULT NULL,
  `address` TEXT DEFAULT NULL,
  `blood_group` VARCHAR(20) DEFAULT NULL,
  `allergies` TEXT DEFAULT NULL,
  `medical_notes` TEXT DEFAULT NULL,
  `created_at` DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (`user_id`) REFERENCES `users` (`uid`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. User Saved Addresses Table
CREATE TABLE `user_addresses` (
  `id` VARCHAR(255) PRIMARY KEY,
  `user_id` VARCHAR(255) NOT NULL,
  `label` VARCHAR(50) NOT NULL DEFAULT 'HOME',
  `full_address` TEXT NOT NULL,
  `landmark` VARCHAR(255) DEFAULT NULL,
  `is_default` TINYINT(1) NOT NULL DEFAULT 0,
  `created_at` DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (`user_id`) REFERENCES `users` (`uid`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Categories Table
CREATE TABLE `categories` (
  `id` VARCHAR(50) PRIMARY KEY,
  `name` VARCHAR(100) NOT NULL,
  `slug` VARCHAR(100) NOT NULL UNIQUE,
  `icon` VARCHAR(50) DEFAULT 'syringe',
  `color_class` VARCHAR(100) DEFAULT 'bg-emerald-50 text-emerald-700',
  `description` TEXT DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. Services Catalog Table
CREATE TABLE `services` (
  `id` VARCHAR(50) PRIMARY KEY,
  `title` VARCHAR(150) NOT NULL,
  `subtitle` VARCHAR(200) DEFAULT NULL,
  `price` DOUBLE NOT NULL,
  `unit` VARCHAR(50) DEFAULT 'session',
  `category_id` VARCHAR(50) NOT NULL,
  `image_type` VARCHAR(50) DEFAULT 'injection',
  `duration` VARCHAR(50) DEFAULT '20 mins',
  `description` TEXT DEFAULT NULL,
  `is_popular` TINYINT(1) DEFAULT 0,
  `is_active` TINYINT(1) DEFAULT 1,
  FOREIGN KEY (`category_id`) REFERENCES `categories` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 7. Specialists / Providers Table
CREATE TABLE `specialists` (
  `id` VARCHAR(50) PRIMARY KEY,
  `user_id` VARCHAR(255) DEFAULT NULL,
  `name` VARCHAR(100) NOT NULL,
  `role` VARCHAR(100) DEFAULT 'Care Specialist • RN',
  `rating` DOUBLE DEFAULT 4.8,
  `review_count` INT DEFAULT 136,
  `experience` VARCHAR(50) DEFAULT '5+ years',
  `phone` VARCHAR(30) NOT NULL,
  `avatar_url` TEXT DEFAULT NULL,
  `vehicle` VARCHAR(100) DEFAULT 'Hero Electric Optima (Green)',
  `plate_number` VARCHAR(50) DEFAULT 'HR-26-EM-4821',
  `distance` VARCHAR(50) DEFAULT '1.4 km away',
  `eta_minutes` INT DEFAULT 18,
  `latitude` DOUBLE DEFAULT 28.4680,
  `longitude` DOUBLE DEFAULT 77.0320,
  `is_available` TINYINT(1) DEFAULT 1
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 8. Provider Documents Table
CREATE TABLE `provider_documents` (
  `id` VARCHAR(255) PRIMARY KEY,
  `provider_id` VARCHAR(50) NOT NULL,
  `document_type` VARCHAR(100) NOT NULL,
  `document_name` VARCHAR(255) NOT NULL,
  `status` VARCHAR(50) DEFAULT 'pending',
  `rejection_reason` TEXT DEFAULT NULL,
  `created_at` DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (`provider_id`) REFERENCES `specialists` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 9. Bookings Table
CREATE TABLE `bookings` (
  `id` VARCHAR(50) PRIMARY KEY,
  `booking_code` VARCHAR(50) NOT NULL UNIQUE,
  `patient_name` VARCHAR(100) NOT NULL DEFAULT 'Patient User',
  `patient_phone` VARCHAR(30) NOT NULL DEFAULT '+91 98712 34567',
  `delivery_address` VARCHAR(255) NOT NULL DEFAULT 'BIS DLF Phase 5, Gurugram',
  `status` VARCHAR(50) DEFAULT 'confirmed',
  `subtotal` DOUBLE NOT NULL,
  `convenience_fee` DOUBLE DEFAULT 90.0,
  `total_amount` DOUBLE NOT NULL,
  `specialist_id` VARCHAR(50) DEFAULT NULL,
  `created_at` DATETIME DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (`specialist_id`) REFERENCES `specialists` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 10. Booking Items Table
CREATE TABLE `booking_items` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `booking_id` VARCHAR(50) NOT NULL,
  `service_id` VARCHAR(50) NOT NULL,
  `quantity` INT DEFAULT 1,
  `unit_price` DOUBLE NOT NULL,
  `subtotal` DOUBLE NOT NULL,
  FOREIGN KEY (`booking_id`) REFERENCES `bookings` (`id`) ON DELETE CASCADE,
  FOREIGN KEY (`service_id`) REFERENCES `services` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 11. Tracking Updates Table
CREATE TABLE `tracking_updates` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `booking_id` VARCHAR(50) NOT NULL,
  `status` VARCHAR(50) NOT NULL,
  `eta_minutes` INT DEFAULT 18,
  `latitude` DOUBLE DEFAULT 28.4595,
  `longitude` DOUBLE DEFAULT 77.0266,
  `speed_kmh` DOUBLE DEFAULT 28.0,
  `notes` TEXT DEFAULT NULL,
  `created_at` DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (`booking_id`) REFERENCES `bookings` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 12. Patient Prescriptions Table
CREATE TABLE `prescriptions` (
  `id` VARCHAR(255) PRIMARY KEY,
  `patient_id` VARCHAR(255) NOT NULL,
  `medication_name` VARCHAR(255) NOT NULL,
  `dosage` VARCHAR(100) DEFAULT NULL,
  `doctor_name` VARCHAR(255) DEFAULT NULL,
  `file_url` TEXT DEFAULT NULL,
  `created_at` DATETIME DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 13. Patient Vitals History Table
CREATE TABLE `vitals_history` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `patient_id` VARCHAR(255) NOT NULL,
  `systolic` INT DEFAULT 120,
  `diastolic` INT DEFAULT 80,
  `heart_rate` INT DEFAULT 72,
  `spo2` INT DEFAULT 98,
  `temperature_f` DOUBLE DEFAULT 98.6,
  `recorded_at` DATETIME DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 14. Provider Reviews Table
CREATE TABLE `reviews` (
  `id` VARCHAR(255) PRIMARY KEY,
  `specialist_id` VARCHAR(50) NOT NULL,
  `patient_name` VARCHAR(255) DEFAULT 'Patient User',
  `rating` DOUBLE DEFAULT 5.0,
  `comment` TEXT DEFAULT NULL,
  `created_at` DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (`specialist_id`) REFERENCES `specialists` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 15. Care Messages Table
CREATE TABLE `care_messages` (
  `id` VARCHAR(255) PRIMARY KEY,
  `booking_id` VARCHAR(50) NOT NULL,
  `sender_role` VARCHAR(50) NOT NULL,
  `text` TEXT NOT NULL,
  `sent_at` DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (`booking_id`) REFERENCES `bookings` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
