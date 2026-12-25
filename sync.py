# Reads punches from the devices (read only) and uploads them. Needs: pip install pyzk firebase-admin
import firebase_admin
from firebase_admin import credentials, firestore
from zk import ZK

DEVICES = [('A', '192.168.1.201', 0)]  # (site, IP, Comm Key) - use your values, add site B
LIVE = '2026-12-25'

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
        if date < LIVE or emp not in ids:
            continue
        ref = db.collection('punches').document(f'{emp}_{site}_{date}_{time}')
        batch.set(ref, {'uid': ids[emp], 'employeeId': emp, 'site': site, 'date': date, 'time': time})
        n += 1
        if n % 400 == 0:
            batch.commit()
            batch = db.batch()
    batch.commit()
    print(site, 'uploaded', n)
