# Reads punches from the devices (read only) and uploads them. Needs: pip install pyzk firebase-admin
from calendar import monthrange
from datetime import date as calendar_date, datetime, timezone
import firebase_admin
from firebase_admin import credentials, firestore
from zk import ZK

DEVICES = [('A', '192.168.1.201', 0)]  # (site, IP, Comm Key) - use your values, add site B


def shift_months(value, amount):
    month_index = value.month - 1 + amount
    year = value.year + month_index // 12
    month = month_index % 12 + 1
    day = min(value.day, monthrange(year, month)[1])
    return calendar_date(year, month, day)


RETENTION_START = shift_months(calendar_date.today(), -4)


def punch_expiration(value):
    year, month, day = map(int, value.split('-'))
    expiration = shift_months(calendar_date(year, month, day), 4)
    return datetime(expiration.year, expiration.month, expiration.day, tzinfo=timezone.utc)

firebase_admin.initialize_app(credentials.Certificate('serviceAccount.json'))
db = firestore.client()
ids = {u.get('employeeId'): u.id for u in db.collection('users').stream() if u.to_dict().get('employeeId')}

for site, ip, key in DEVICES:
    try:
        conn = ZK(ip, port=4370, password=key, timeout=10).connect()
        try:
            logs = conn.get_attendance()
        finally:
            conn.disconnect()
    except Exception as err:
        print(site, 'failed:', err)
        continue
    batch, n = db.batch(), 0
    for r in logs:
        date, time, emp = r.timestamp.strftime('%Y-%m-%d'), r.timestamp.strftime('%H:%M'), str(r.user_id)
        if calendar_date.fromisoformat(date) < RETENTION_START or emp not in ids:
            continue
        ref = db.collection('punches').document(f'{ids[emp]}_{date}_{time}')
        batch.set(ref, {
            'uid': ids[emp],
            'employeeId': emp,
            'site': site,
            'date': date,
            'time': time,
            'expiresAt': punch_expiration(date),
        })
        n += 1
        if n % 400 == 0:
            batch.commit()
            batch = db.batch()
    batch.commit()
    print(site, 'uploaded', n)
