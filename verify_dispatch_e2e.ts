import assert from 'node:assert/strict';
import mysql from 'mysql2/promise';
import dotenv from 'dotenv';

dotenv.config();

const BASE_URL = 'http://localhost:3000';

const pool = mysql.createPool({
  host: process.env.MYSQL_HOST || 'srv2108.hstgr.io',
  port: parseInt(process.env.MYSQL_PORT || '3306', 10),
  user: process.env.MYSQL_USER || 'u822437904_m2m_admin',
  password: process.env.MYSQL_PASSWORD || 'Hareem@sep2026',
  database: process.env.MYSQL_DATABASE || 'u822437904_map2medic',
  waitForConnections: true,
  connectionLimit: 5,
});

async function api(path: string, init?: RequestInit) {
  const res = await fetch(`${BASE_URL}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, ok: res.ok, data: json };
}

async function cleanupTestData() {
  const testIds = ['QA-CX-001', 'QA-CX-002', 'QA-CX-003'];
  for (const bid of testIds) {
    await pool.execute('DELETE FROM visit_dispatch_attempts WHERE visit_id = ?', [bid]).catch(() => {});
    await pool.execute('DELETE FROM booking_requests WHERE booking_id = ?', [bid]).catch(() => {});
    await pool.execute('DELETE FROM booking_items WHERE booking_id = ?', [bid]).catch(() => {});
    await pool.execute('DELETE FROM booking_status_history WHERE booking_id = ?', [bid]).catch(() => {});
    await pool.execute('DELETE FROM bookings WHERE id = ?', [bid]).catch(() => {});
  }
  await pool.execute("DELETE FROM provider_skills WHERE provider_id IN ('prov-qa-1', 'prov-qa-2')").catch(() => {});
  await pool.execute("DELETE FROM provider_live_locations WHERE provider_id IN ('prov-qa-1', 'prov-qa-2')").catch(() => {});
  await pool.execute("DELETE FROM provider_profiles WHERE user_id IN ('usr-qa-prov-1', 'usr-qa-prov-2')").catch(() => {});
  await pool.execute("DELETE FROM providers WHERE id IN ('prov-qa-1', 'prov-qa-2')").catch(() => {});
  await pool.execute("DELETE FROM service_required_skills WHERE service_id = 'srv-qa-test'").catch(() => {});
  await pool.execute("DELETE FROM service_pricing WHERE id = 'srv-qa-test'").catch(() => {});
  await pool.execute("DELETE FROM clinical_skills WHERE id = 'skl-qa-test'").catch(() => {});
  await pool.execute("DELETE FROM users WHERE uid IN ('usr-qa-prov-1', 'usr-qa-prov-2', 'usr-qa-pat-1')").catch(() => {});
}

async function seedTestFixtures() {
  await cleanupTestData();

  const [catRows]: any = await pool.execute('SELECT id FROM service_categories LIMIT 1');
  const categoryId = catRows?.[0]?.id || 'cat_nursing';

  await pool.execute(
    `INSERT INTO users (uid, email, name, phone, role) VALUES
     ('usr-qa-pat-1', 'qa.pat1@test.local', 'QA Test Patient', '+919900001111', 'patient'),
     ('usr-qa-prov-1', 'qa.prov1@test.local', 'QA Nurse One (Closer)', '+919900002221', 'provider'),
     ('usr-qa-prov-2', 'qa.prov2@test.local', 'QA Nurse Two (Backup)', '+919900002222', 'provider');`
  );

  await pool.execute(
    `INSERT INTO providers (id, user_id, title, avatar, experience_years, distance_km, eta_minutes, is_available, current_location_name, hourly_rate, bio) VALUES
     ('prov-qa-1', 'usr-qa-prov-1', 'Senior Critical Care RN', '/assets/ui/hero_doctor.png', 7, 0.2, 6, 1, 'DLF Phase 5 Hub', 450, 'MD / Critical Care RN'),
     ('prov-qa-2', 'usr-qa-prov-2', 'Registered Home Care Nurse', '/assets/ui/hero_doctor.png', 5, 0.8, 10, 1, 'Cyber City Hub', 400, 'BSN / Home Care Specialist');`
  );

  // Place prov-qa-1 closer (0.1 km) to (28.4850, 77.0900) than prov-qa-2 (1.5 km)
  await pool.execute(
    `INSERT INTO provider_live_locations (provider_id, latitude, longitude, duty_status) VALUES
     ('prov-qa-1', 28.4855, 77.0905, 'online_idle'),
     ('prov-qa-2', 28.4980, 77.0950, 'online_idle');`
  );

  await pool.execute(
    `INSERT INTO clinical_skills (id, skill_name, requires_license_verification)
     VALUES ('skl-qa-test', 'QA Isolated Clinical Protocol', 1);`
  );

  await pool.execute(
    `INSERT INTO service_pricing (id, category_id, name, layman_title, layman_subtitle, price, base_amount_label, duration, service_type, description, is_price_on_request)
     VALUES ('srv-qa-test', ?, 'QA Isolated Visit Service', 'QA Visit', 'Isolated E2E Check', 299, 'per visit', '30 mins', 'Home Visit', 'QA Test Service', 0);`,
    [categoryId]
  );

  await pool.execute(
    `INSERT INTO service_required_skills (service_id, skill_id, minimum_proficiency)
     VALUES ('srv-qa-test', 'skl-qa-test', 'junior');`
  );

  await pool.execute(
    `INSERT INTO provider_skills (provider_id, skill_id, proficiency_level, is_verified) VALUES
     ('prov-qa-1', 'skl-qa-test', 'specialist', 1),
     ('prov-qa-2', 'skl-qa-test', 'experienced', 1);`
  );
}

async function runTests() {
  console.log('1) Seeding isolated QA test fixtures in Hostinger MySQL...');
  await seedTestFixtures();

  // Check eligible providers initially: both prov-qa-1 and prov-qa-2 should appear, ranked prov-qa-1 first
  const initElig = await api('/api/v1/providers/eligible?serviceIds=srv-qa-test&patientLat=28.4850&patientLng=77.0900');
  assert.equal(initElig.status, 200);
  assert.equal(initElig.data.length, 2, 'Expected 2 eligible QA providers initially');
  assert.equal(initElig.data[0].id, 'prov-qa-1', 'Closest provider prov-qa-1 must rank #1');
  console.log('   PASS: Eligible providers ranked by distance:', initElig.data.map((p: any) => `${p.id}(${p.distanceKm}km)`));

  // TEST 2: Create AUTO booking -> Strict Privacy Redaction + Pending Dispatch to prov-qa-1 (20s window)
  console.log('2) Creating AUTO booking QA-CX-001 & verifying strict pre-acceptance privacy...');
  const createRes = await api('/api/bookings', {
    method: 'POST',
    body: JSON.stringify({
      id: 'QA-CX-001',
      patientId: 'usr-qa-pat-1',
      serviceId: 'srv-qa-test',
      serviceName: 'QA Isolated Visit Service',
      category: 'injections',
      serviceType: 'Home Visit',
      patientName: 'QA Test Patient',
      patientAge: 34,
      patientPhone: '+919900001111',
      patientAddress: 'DLF Phase 5, Gurugram',
      date: '2026-11-18',
      timeSlot: 'Immediate',
      assignmentMode: 'AUTO',
      basePrice: 299,
      platformFee: 30,
      discount: 0,
      totalAmount: 329,
      paymentMethod: 'upi',
      paymentStatus: 'paid',
      bookingItems: [{ id: 'item-qa-1', serviceId: 'srv-qa-test', title: 'QA Visit', price: 299, quantity: 1 }]
    })
  });
  assert.equal(createRes.status, 201, `Create booking failed: ${JSON.stringify(createRes.data)}`);
  assert.equal(createRes.data.status, 'requested');
  assert.equal(createRes.data.providerId, null, 'Pre-acceptance providerId MUST be redacted');
  assert.equal(createRes.data.providerName, null, 'Pre-acceptance providerName MUST be redacted');
  assert.equal(createRes.data.providerPhone, null, 'Pre-acceptance providerPhone MUST be redacted');
  assert.equal(createRes.data.startServiceOtp, null, 'Pre-acceptance OTP MUST be redacted');
  assert.equal(createRes.data.maskedCallEnabled, false, 'Masked call MUST be false before acceptance');

  // Verify GET /api/bookings/:id, /api/bookings/active, /api/v1/bookings/:id/request-status, /api/v1/tracking/:id all redact
  const [singleRes, activeRes, reqStatusRes, trackRes] = await Promise.all([
    api('/api/bookings/QA-CX-001'),
    api('/api/bookings/active?patientId=usr-qa-pat-1'),
    api('/api/v1/bookings/QA-CX-001/request-status'),
    api('/api/v1/tracking/QA-CX-001')
  ]);
  assert.equal(singleRes.data.providerId, null, 'GET /bookings/:id leaked providerId');
  assert.equal(singleRes.data.providerName, null, 'GET /bookings/:id leaked providerName');
  const activeItem = Array.isArray(activeRes.data) ? activeRes.data.find((b: any) => b.id === 'QA-CX-001') : activeRes.data;
  assert.ok(activeItem, 'GET /bookings/active must include QA-CX-001');
  assert.equal(activeItem.providerId, null, 'GET /bookings/active leaked providerId');
  assert.equal(activeItem.providerName, null, 'GET /bookings/active leaked providerName');
  assert.ok(!reqStatusRes.data.providerId, 'GET request-status leaked providerId');
  assert.ok(!reqStatusRes.data.providerName, 'GET request-status leaked providerName');
  assert.ok(!reqStatusRes.data.provider, 'GET request-status leaked provider object');
  assert.equal(reqStatusRes.data.maskedCallEnabled, false);
  assert.equal(reqStatusRes.data.status, 'PENDING');
  assert.ok(reqStatusRes.data.remainingSeconds > 0 && reqStatusRes.data.remainingSeconds <= 20, `Expected <=20s window, got ${reqStatusRes.data.remainingSeconds}`);
  assert.equal(trackRes.data.providerRedacted, true, 'GET tracking must set providerRedacted: true');
  assert.equal(trackRes.data.masked_call_enabled, false);
  assert.ok(!trackRes.data.providerName, 'GET tracking leaked providerName');
  assert.ok(!trackRes.data.latitude, 'GET tracking leaked coordinates');
  console.log('   PASS: All pre-acceptance endpoints strictly redact clinician identity, OTP, and GPS.');

  // TEST 3: Exclusivity check while prov-qa-1 holds pending dispatch offer
  console.log('3) Verifying active pending dispatch exclusivity & 409 duplicate-booking guard...');
  const eligWhilePending = await api('/api/v1/providers/eligible?serviceIds=srv-qa-test&patientLat=28.4850&patientLng=77.0900');
  assert.equal(eligWhilePending.data.length, 1, 'prov-qa-1 with active pending offer MUST be excluded');
  assert.equal(eligWhilePending.data[0].id, 'prov-qa-2');

  const availProviders = await api('/api/providers?availableOnly=true');
  assert.ok(!availProviders.data.some((p: any) => p.id === 'prov-qa-1'), '/api/providers?availableOnly=true must exclude prov-qa-1');

  // Verify incoming request visible to prov-qa-1 and NOT prov-qa-2
  const [inc1, inc2] = await Promise.all([
    api('/api/v1/providers/prov-qa-1/incoming-requests'),
    api('/api/v1/providers/prov-qa-2/incoming-requests')
  ]);
  assert.equal(inc1.data.length, 1, 'prov-qa-1 should see the incoming dispatch');
  assert.equal(inc2.data.length, 0, 'prov-qa-2 should not see it yet');
  const attempt1Id = inc1.data[0].requestId;

  // Verify active-booking guard prevents same patient creating QA-CX-002 concurrently
  const dupBooking = await api('/api/bookings', {
    method: 'POST',
    body: JSON.stringify({
      id: 'QA-CX-002',
      patientId: 'usr-qa-pat-1',
      serviceId: 'srv-qa-test',
      patientPhone: '+919900001111',
      patientName: 'QA Test Patient',
      patientAddress: 'DLF Phase 5',
      date: '2026-11-18',
      timeSlot: 'Immediate',
      totalAmount: 329
    })
  });
  assert.equal(dupBooking.status, 409, 'Expected 409 Conflict when patient already has an active booking');
  console.log('   PASS: Exclusivity & 409 patient concurrency guard enforced.');

  // TEST 4: Differentiated Auto-Rerouting (Decline -> Blacklist vs Timeout -> Second-Pass Retry -> Exhaustion)
  console.log('4) Testing Decline blacklisting, 20s Timeout, Pass 2 Retry, and Exhaustion...');
  const declineRes = await api(`/api/v1/booking-requests/${attempt1Id}/respond`, {
    method: 'POST',
    body: JSON.stringify({ action: 'DECLINE', providerId: 'prov-qa-1' })
  });
  assert.equal(declineRes.status, 200);
  assert.equal(declineRes.data.status, 'DECLINED');
  assert.equal(declineRes.data.nextDispatch.status, 'PENDING');
  assert.equal(declineRes.data.nextDispatch.bookingId, 'QA-CX-001');

  // prov-qa-2 should now have the pending incoming request
  const inc2AfterDecline = await api('/api/v1/providers/prov-qa-2/incoming-requests');
  assert.equal(inc2AfterDecline.data.length, 1, 'prov-qa-2 should receive rerouted offer immediately');
  assert.equal(inc2AfterDecline.data[0].attemptNumber, 1);
  assert.equal(inc2AfterDecline.data[0].passNumber, 1);
  const attempt2Id = inc2AfterDecline.data[0].requestId;

  // Verify prov-qa-1 is permanently excluded from eligible list for QA-CX-001
  const eligForVisitAfterDecline = await api('/api/v1/providers/eligible?serviceIds=srv-qa-test&bookingId=QA-CX-001');
  assert.ok(!eligForVisitAfterDecline.data.some((p: any) => p.id === 'prov-qa-1'), 'Declined prov-qa-1 must be excluded for QA-CX-001');

  // Force 20s timeout on attempt2Id in DB and trigger poll on request-status -> should Pass 2 retry prov-qa-2 ONLY (never prov-qa-1!)
  await pool.execute(`UPDATE visit_dispatch_attempts SET expires_at = DATE_SUB(NOW(), INTERVAL 2 SECOND) WHERE id = ?`, [attempt2Id]);
  await pool.execute(`UPDATE booking_requests SET expires_at = DATE_SUB(NOW(), INTERVAL 2 SECOND) WHERE id = ?`, [attempt2Id]);

  const statusAfterTimeout1 = await api('/api/v1/bookings/QA-CX-001/request-status');
  if (statusAfterTimeout1.data.status !== 'PENDING') {
    const [dbgBk]: any = await pool.execute('SELECT id, status, assignment_mode, provider_id FROM bookings WHERE id = ?', ['QA-CX-001']);
    const [dbgAtt]: any = await pool.execute('SELECT id, provider_id, attempt_number, pass_number, outcome, requested_at, expires_at, NOW() as db_now FROM visit_dispatch_attempts WHERE visit_id = ?', ['QA-CX-001']);
    console.error('DEBUG statusAfterTimeout1:', statusAfterTimeout1.data, 'BOOKING:', dbgBk, 'ATTEMPTS:', dbgAtt);
  }
  assert.equal(statusAfterTimeout1.data.status, 'PENDING', 'Expected Pass 2 retry PENDING for timed-out provider');
  assert.equal(statusAfterTimeout1.data.attemptNumber, 2, 'Expected attemptNumber = 2 on Pass 2 retry');
  assert.equal(statusAfterTimeout1.data.passNumber, 2, 'Expected passNumber = 2 on second-pass retry');

  const inc1DuringPass2 = await api('/api/v1/providers/prov-qa-1/incoming-requests');
  const inc2DuringPass2 = await api('/api/v1/providers/prov-qa-2/incoming-requests');
  assert.equal(inc1DuringPass2.data.length, 0, 'Blacklisted prov-qa-1 MUST NEVER receive Pass 2 retry');
  assert.equal(inc2DuringPass2.data.length, 1, 'Timed-out prov-qa-2 MUST receive Pass 2 retry');
  const attempt3Id = inc2DuringPass2.data[0].requestId;

  // Force 20s timeout on Pass 2 attempt -> pool exhausted -> no_provider_available (capped at 2 attempts)
  await pool.execute(`UPDATE visit_dispatch_attempts SET expires_at = DATE_SUB(NOW(), INTERVAL 2 SECOND) WHERE id = ?`, [attempt3Id]);
  await pool.execute(`UPDATE booking_requests SET expires_at = DATE_SUB(NOW(), INTERVAL 2 SECOND) WHERE id = ?`, [attempt3Id]);

  const statusAfterTimeout2 = await api('/api/v1/bookings/QA-CX-001/request-status');
  assert.equal(statusAfterTimeout2.data.status, 'NO_PROVIDER_AVAILABLE');
  assert.equal(statusAfterTimeout2.data.bookingStatus, 'no_provider_available');

  // Verify expired offer cannot be accepted (409 Conflict)
  const lateAccept = await api(`/api/v1/booking-requests/${attempt3Id}/respond`, {
    method: 'POST',
    body: JSON.stringify({ action: 'ACCEPT', providerId: 'prov-qa-2' })
  });
  assert.equal(lateAccept.status, 409, 'Accepting an expired offer must fail with 409 Conflict');

  // Check DB audit rows
  const [vdaAudit]: any = await pool.execute('SELECT provider_id, attempt_number, pass_number, outcome FROM visit_dispatch_attempts WHERE visit_id = ? ORDER BY requested_at ASC', ['QA-CX-001']);
  assert.deepEqual(
    vdaAudit.map((r: any) => ({ p: r.provider_id, a: r.attempt_number, pass: r.pass_number, o: r.outcome })),
    [
      { p: 'prov-qa-1', a: 1, pass: 1, o: 'declined' },
      { p: 'prov-qa-2', a: 1, pass: 1, o: 'timed_out' },
      { p: 'prov-qa-2', a: 2, pass: 2, o: 'timed_out' }
    ]
  );
  console.log('   PASS: Dispatch audit log verified:', vdaAudit.map((r: any) => `${r.provider_id}:p${r.pass_number}/a${r.attempt_number}=${r.outcome}`));

  // TEST 5: Retry dispatch + Concurrent Race Condition Guard + Acceptance Identity Unlock + Complete -> Re-eligibility
  console.log('5) Testing Retry Dispatch, Concurrent Race-Condition Guard, Acceptance Unlock, and Terminal Release...');
  const retryRes = await api('/api/v1/bookings/QA-CX-001/retry-dispatch', { method: 'POST' });
  assert.equal(retryRes.status, 200);
  assert.equal(retryRes.data.status, 'PENDING');

  // Should route ONLY to prov-qa-2 (since prov-qa-1 explicitly declined this visit!)
  const inc2Retry = await api('/api/v1/providers/prov-qa-2/incoming-requests');
  assert.equal(inc2Retry.data.length, 1, 'Retry should skip permanently declined prov-qa-1 and offer to prov-qa-2');
  const retryReqId = inc2Retry.data[0].requestId;

  // Fire two concurrent ACCEPT requests on the same offer to test row-level locking
  const [race1, race2] = await Promise.all([
    api(`/api/v1/booking-requests/${retryReqId}/respond`, {
      method: 'POST',
      body: JSON.stringify({ action: 'ACCEPT', providerId: 'prov-qa-2' })
    }),
    api(`/api/v1/booking-requests/${retryReqId}/respond`, {
      method: 'POST',
      body: JSON.stringify({ action: 'ACCEPT', providerId: 'prov-qa-2' })
    })
  ]);
  const statuses = [race1.status, race2.status].sort();
  assert.deepEqual(statuses, [200, 409], `Expected one 200 and one 409 on concurrent ACCEPT, got ${statuses}`);

  // Verify prov-qa-2 is now busy & excluded from eligible list
  const eligAfterAccept = await api('/api/v1/providers/eligible?serviceIds=srv-qa-test');
  assert.equal(eligAfterAccept.data.length, 1);
  assert.equal(eligAfterAccept.data[0].id, 'prov-qa-1', 'prov-qa-2 is busy on active visit so only prov-qa-1 is free for OTHER visits');

  // Verify acceptance unlocks full clinician profile + OTP + masked call
  const unlockedRes = await api('/api/bookings/QA-CX-001');
  assert.equal(unlockedRes.data.status, 'accepted');
  assert.equal(unlockedRes.data.providerId, 'prov-qa-2');
  assert.equal(unlockedRes.data.providerName, 'QA Nurse Two (Backup)');
  assert.equal(unlockedRes.data.maskedCallEnabled, true);
  assert.ok(unlockedRes.data.startServiceOtp, 'OTP must unlock after acceptance');
  const visitOtp = unlockedRes.data.startServiceOtp;

  const unlockedTrack = await api('/api/v1/tracking/QA-CX-001');
  assert.equal(unlockedTrack.data.providerRedacted, false, 'Tracking must unlock after acceptance');
  assert.equal(unlockedTrack.data.masked_call_enabled, true);
  assert.equal(unlockedTrack.data.providerName, 'QA Nurse Two (Backup)');

  // Walk full lifecycle: enroute -> arrived -> start-service (OTP) -> complete-provider -> complete-patient
  const enrouteRes = await api('/api/bookings/QA-CX-001/enroute', { method: 'POST', body: JSON.stringify({ etaMinutes: 9 }) });
  assert.equal(enrouteRes.status, 200);
  assert.equal(enrouteRes.data.status, 'enroute');

  const arrivedRes = await api('/api/bookings/QA-CX-001/arrived', { method: 'POST' });
  assert.equal(arrivedRes.status, 200);
  assert.equal(arrivedRes.data.status, 'arrived');

  const startRes = await api('/api/bookings/QA-CX-001/start-service', { method: 'POST', body: JSON.stringify({ otp: visitOtp }) });
  assert.equal(startRes.status, 200);
  assert.equal(startRes.data.success, true);

  const compProvRes = await api('/api/bookings/QA-CX-001/complete-provider', { method: 'POST' });
  assert.equal(compProvRes.status, 200);
  const compPatRes = await api('/api/bookings/QA-CX-001/complete-patient', { method: 'POST' });
  assert.equal(compPatRes.status, 200);
  assert.equal(compPatRes.data.status, 'completed');

  // Verify prov-qa-2 is immediately eligible again after completion!
  const eligAfterComplete = await api('/api/v1/providers/eligible?serviceIds=srv-qa-test');
  assert.equal(eligAfterComplete.data.length, 2, 'Both QA providers must be eligible again after terminal completion');
  console.log('   PASS: Concurrent race guard, identity unlock, full lifecycle, and post-completion release verified!');
}

runTests()
  .catch((err) => {
    console.error('❌ E2E TEST FAILED:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    console.log('6) Cleaning up all QA test rows from Hostinger MySQL...');
    await cleanupTestData();
    await pool.end();
  });
