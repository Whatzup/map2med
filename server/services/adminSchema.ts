import { executeStmt, queryOne, withConnection } from '../db.ts';
import type { DbConnection } from '../db.ts';

let schemaReady = false;
let schemaPromise: Promise<void> | null = null;

const DEFAULT_ADMIN_PERMISSIONS: Array<[string, string, string]> = [
  ['super_admin', 'overview', 'read'],
  ['super_admin', 'providers', 'read'],
  ['super_admin', 'providers', 'verify'],
  ['super_admin', 'providers', 'write'],
  ['super_admin', 'bookings', 'read'],
  ['super_admin', 'bookings', 'write'],
  ['super_admin', 'bookings', 'override'],
  ['super_admin', 'users', 'read'],
  ['super_admin', 'users', 'write'],
  ['super_admin', 'staff', 'read'],
  ['super_admin', 'staff', 'write'],
  ['super_admin', 'catalog', 'read'],
  ['super_admin', 'catalog', 'write'],
  ['super_admin', 'phi', 'read'],
  ['super_admin', 'audit_logs', 'read'],
  ['super_admin', 'feedback', 'read'],
  ['super_admin', 'payouts', 'approve'],
  ['clinical_verifier', 'overview', 'read'],
  ['clinical_verifier', 'providers', 'read'],
  ['clinical_verifier', 'providers', 'verify'],
  ['clinical_verifier', 'bookings', 'read'],
  ['clinical_verifier', 'phi', 'read'],
  ['clinical_verifier', 'feedback', 'read'],
  ['dispatch_ops', 'overview', 'read'],
  ['dispatch_ops', 'providers', 'read'],
  ['dispatch_ops', 'bookings', 'read'],
  ['dispatch_ops', 'bookings', 'write'],
  ['dispatch_ops', 'bookings', 'override'],
  ['dispatch_ops', 'users', 'read'],
  ['dispatch_ops', 'feedback', 'read'],
  ['finance_admin', 'overview', 'read'],
  ['finance_admin', 'providers', 'read'],
  ['finance_admin', 'providers', 'verify'],
  ['finance_admin', 'bookings', 'read'],
  ['finance_admin', 'catalog', 'read'],
  ['finance_admin', 'catalog', 'write'],
  ['finance_admin', 'payouts', 'approve'],
  ['support_agent', 'overview', 'read'],
  ['support_agent', 'bookings', 'read'],
  ['support_agent', 'users', 'read'],
  ['support_agent', 'feedback', 'read'],
];

async function columnExists(
  conn: DbConnection,
  tableName: string,
  columnName: string
): Promise<boolean> {
  const row = await queryOne(
    conn,
    `SELECT 1 AS ok
     FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = ?
       AND COLUMN_NAME = ?
     LIMIT 1;`,
    [tableName, columnName]
  );
  return Boolean(row);
}

async function addColumnIfMissing(
  conn: DbConnection,
  tableName: string,
  columnName: string,
  ddlFragment: string
): Promise<void> {
  if (!(await columnExists(conn, tableName, columnName))) {
    await executeStmt(conn, `ALTER TABLE \`${tableName}\` ADD COLUMN ${ddlFragment};`);
  }
}

export async function ensureAdminSchema(force = false): Promise<void> {
  if (schemaReady && !force) return;
  if (schemaPromise && !force) return schemaPromise;

  schemaPromise = (async () => {
    await withConnection(async (conn) => {
      await addColumnIfMissing(
        conn,
        'users',
        'admin_role',
        "`admin_role` ENUM('super_admin','clinical_verifier','dispatch_ops','finance_admin','support_agent') NULL DEFAULT NULL AFTER `role`"
      );
      await addColumnIfMissing(
        conn,
        'users',
        'account_status',
        "`account_status` ENUM('active','suspended','deactivated') NOT NULL DEFAULT 'active' AFTER `admin_role`"
      );
      await addColumnIfMissing(
        conn,
        'users',
        'password_hash',
        '`password_hash` VARCHAR(255) NULL DEFAULT NULL AFTER `account_status`'
      );
      await addColumnIfMissing(
        conn,
        'users',
        'totp_secret',
        '`totp_secret` VARCHAR(64) NULL DEFAULT NULL AFTER `password_hash`'
      );
      await addColumnIfMissing(
        conn,
        'users',
        'is_2fa_enabled',
        '`is_2fa_enabled` TINYINT(1) NOT NULL DEFAULT 0 AFTER `totp_secret`'
      );
      await addColumnIfMissing(
        conn,
        'users',
        'suspended_reason',
        '`suspended_reason` TEXT NULL AFTER `is_2fa_enabled`'
      );
      await addColumnIfMissing(
        conn,
        'users',
        'suspended_at',
        '`suspended_at` DATETIME NULL DEFAULT NULL AFTER `suspended_reason`'
      );
      await addColumnIfMissing(
        conn,
        'users',
        'last_login_at',
        '`last_login_at` DATETIME NULL DEFAULT NULL AFTER `suspended_at`'
      );

      const hadVerificationStatus = await columnExists(
        conn,
        'providers',
        'verification_status'
      );
      await addColumnIfMissing(
        conn,
        'providers',
        'verification_status',
        "`verification_status` ENUM('unverified','pending_review','under_review','approved','rejected','suspended') NOT NULL DEFAULT 'pending_review' AFTER `total_reviews`"
      );
      await addColumnIfMissing(
        conn,
        'providers',
        'verified_by',
        '`verified_by` VARCHAR(255) NULL DEFAULT NULL AFTER `verification_status`'
      );
      await addColumnIfMissing(
        conn,
        'providers',
        'verified_at',
        '`verified_at` DATETIME NULL DEFAULT NULL AFTER `verified_by`'
      );
      await addColumnIfMissing(
        conn,
        'providers',
        'rejection_reason',
        '`rejection_reason` TEXT NULL AFTER `verified_at`'
      );
      await addColumnIfMissing(
        conn,
        'providers',
        'license_expires_at',
        '`license_expires_at` DATE NULL DEFAULT NULL AFTER `rejection_reason`'
      );
      await addColumnIfMissing(
        conn,
        'providers',
        'commission_rate_pct',
        '`commission_rate_pct` DECIMAL(5,2) NOT NULL DEFAULT 15.00 AFTER `license_expires_at`'
      );
      await addColumnIfMissing(
        conn,
        'providers',
        'cash_credit_limit_paise',
        '`cash_credit_limit_paise` BIGINT NOT NULL DEFAULT 500000 AFTER `commission_rate_pct`'
      );

      if (!hadVerificationStatus) {
        await executeStmt(
          conn,
          `UPDATE providers p
           SET p.verification_status = 'approved',
               p.verified_at = COALESCE(p.verified_at, NOW())
           WHERE EXISTS (
             SELECT 1 FROM provider_skills ps WHERE ps.provider_id = p.id AND ps.is_verified = 1
           )
           OR EXISTS (
             SELECT 1 FROM provider_documents pd WHERE pd.provider_id = p.id AND pd.status = 'verified'
           );`
        );
      }

      await addColumnIfMissing(
        conn,
        'provider_documents',
        'document_expiry_date',
        '`document_expiry_date` DATE NULL DEFAULT NULL AFTER `expiry_date`'
      );
      await addColumnIfMissing(
        conn,
        'provider_documents',
        'reviewed_by',
        '`reviewed_by` VARCHAR(255) NULL DEFAULT NULL AFTER `document_expiry_date`'
      );
      await addColumnIfMissing(
        conn,
        'provider_documents',
        'reviewed_at',
        '`reviewed_at` DATETIME NULL DEFAULT NULL AFTER `reviewed_by`'
      );
      await addColumnIfMissing(
        conn,
        'provider_documents',
        'review_notes',
        '`review_notes` TEXT NULL AFTER `reviewed_at`'
      );

      await executeStmt(
        conn,
        `CREATE TABLE IF NOT EXISTS \`admin_permissions\` (
          \`id\` INT NOT NULL AUTO_INCREMENT,
          \`role_name\` VARCHAR(64) NOT NULL,
          \`resource\` VARCHAR(64) NOT NULL,
          \`action\` VARCHAR(64) NOT NULL,
          \`created_at\` DATETIME DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (\`id\`),
          UNIQUE KEY \`uk_admin_perm_role_res_act\` (\`role_name\`, \`resource\`, \`action\`)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;`
      );

      for (const [roleName, resource, action] of DEFAULT_ADMIN_PERMISSIONS) {
        await executeStmt(
          conn,
          'INSERT IGNORE INTO `admin_permissions` (`role_name`, `resource`, `action`) VALUES (?, ?, ?);',
          [roleName, resource, action]
        );
      }

      await executeStmt(
        conn,
        `CREATE TABLE IF NOT EXISTS \`admin_audit_logs\` (
          \`id\` VARCHAR(255) NOT NULL,
          \`actor_user_id\` VARCHAR(255) NULL,
          \`actor_role\` VARCHAR(64) NOT NULL,
          \`action\` VARCHAR(100) NOT NULL,
          \`target_type\` VARCHAR(64) NOT NULL,
          \`target_id\` VARCHAR(255) NOT NULL,
          \`before_state\` JSON NULL,
          \`after_state\` JSON NULL,
          \`reason\` TEXT NULL,
          \`ip_address\` VARCHAR(45) NULL,
          \`user_agent\` VARCHAR(255) NULL,
          \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (\`id\`),
          KEY \`idx_audit_target\` (\`target_type\`, \`target_id\`),
          KEY \`idx_audit_actor_created\` (\`actor_user_id\`, \`created_at\`),
          CONSTRAINT \`fk_audit_actor_user\` FOREIGN KEY (\`actor_user_id\`) REFERENCES \`users\` (\`uid\`) ON DELETE SET NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;`
      );

      await executeStmt(
        conn,
        `CREATE TABLE IF NOT EXISTS \`provider_bank_accounts\` (
          \`id\` VARCHAR(255) NOT NULL,
          \`provider_id\` VARCHAR(255) NOT NULL,
          \`account_holder_name\` VARCHAR(255) NOT NULL,
          \`account_number_masked\` VARCHAR(64) NOT NULL,
          \`account_number_encrypted\` TEXT NULL,
          \`ifsc_code\` VARCHAR(32) NOT NULL,
          \`upi_id\` VARCHAR(120) NULL,
          \`pan_number\` VARCHAR(32) NOT NULL,
          \`penny_drop_status\` ENUM('pending','verified','failed') NOT NULL DEFAULT 'pending',
          \`verified_by\` VARCHAR(255) NULL,
          \`verified_at\` DATETIME NULL,
          \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (\`id\`),
          UNIQUE KEY \`uk_prov_bank_provider\` (\`provider_id\`),
          CONSTRAINT \`fk_prov_bank_provider\` FOREIGN KEY (\`provider_id\`) REFERENCES \`providers\` (\`id\`) ON DELETE CASCADE,
          CONSTRAINT \`fk_prov_bank_verified_by\` FOREIGN KEY (\`verified_by\`) REFERENCES \`users\` (\`uid\`) ON DELETE SET NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;`
      );

      await executeStmt(
        conn,
        `CREATE TABLE IF NOT EXISTS \`provider_verification_logs\` (
          \`id\` VARCHAR(255) NOT NULL,
          \`provider_id\` VARCHAR(255) NOT NULL,
          \`document_id\` VARCHAR(255) NULL,
          \`previous_status\` VARCHAR(64) NULL,
          \`new_status\` VARCHAR(64) NOT NULL,
          \`actor_user_id\` VARCHAR(255) NULL,
          \`notes\` TEXT NULL,
          \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (\`id\`),
          KEY \`idx_prov_verif_provider\` (\`provider_id\`, \`created_at\`),
          CONSTRAINT \`fk_verif_log_provider\` FOREIGN KEY (\`provider_id\`) REFERENCES \`providers\` (\`id\`) ON DELETE CASCADE,
          CONSTRAINT \`fk_verif_log_doc\` FOREIGN KEY (\`document_id\`) REFERENCES \`provider_documents\` (\`id\`) ON DELETE SET NULL,
          CONSTRAINT \`fk_verif_log_actor\` FOREIGN KEY (\`actor_user_id\`) REFERENCES \`users\` (\`uid\`) ON DELETE SET NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;`
      );
    });
    schemaReady = true;
  })().catch((err) => {
    schemaPromise = null;
    throw err;
  });

  return schemaPromise;
}
