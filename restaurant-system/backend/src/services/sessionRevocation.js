const revokeStoredSession = (db, settingKey, sessionId) =>
  new Promise((resolve, reject) => {
    db.run(
      `DELETE FROM restaurant_settings
        WHERE key = ?
          AND json_extract(value, '$.sessionId') = ?`,
      [settingKey, sessionId],
      function onRevoked(error) {
        if (error) reject(error);
        else resolve(this.changes > 0);
      },
    );
  });

const revokeStoredEmployeeSession = (db, employeeId) =>
  new Promise((resolve, reject) => {
    db.run(
      `DELETE FROM restaurant_settings
        WHERE key = 'payment_counter_session'
          AND json_extract(value, '$.employee_id') = ?`,
      [employeeId],
      function onRevoked(error) {
        if (error) reject(error);
        else resolve(this.changes > 0);
      },
    );
  });

module.exports = { revokeStoredEmployeeSession, revokeStoredSession };
