import json
import os
import sys
from datetime import date


def respond(**data):
    print(json.dumps(data, separators=(",", ":")), flush=True)


def initialize_firebase(service_account_path):
    import firebase_admin
    from firebase_admin import credentials

    if not service_account_path or not os.path.isfile(service_account_path):
        raise ValueError("The selected Firebase service-account file is unavailable.")
    try:
        app = firebase_admin.get_app("attendance-device-bridge")
    except ValueError:
        app = firebase_admin.initialize_app(
            credentials.Certificate(service_account_path),
            name="attendance-device-bridge",
        )
    return app


def verify_admin(request, app):
    from firebase_admin import auth, firestore

    token = request.get("adminToken")
    if not token:
        raise PermissionError("Sign in as an administrator to use device management.")
    claims = auth.verify_id_token(token, app=app, check_revoked=True)
    profile = firestore.client(app=app).collection("users").document(claims["uid"]).get()
    if not profile.exists or profile.to_dict().get("role") != "admin":
        raise PermissionError("Only an administrator can manage fingerprint devices.")
    return claims["uid"]


def connect(request):
    from zk import ZK

    ip, port = request.get("ip"), request.get("port")
    comm_key = request.get("commKey", "0")
    if not ip or not isinstance(port, int) or not 1 <= port <= 65535:
        raise ValueError("A valid device IP and port are required.")
    if not str(comm_key).isdigit():
        raise ValueError("The device communication key must contain digits only.")
    try:
        connection = ZK(
            ip,
            port=port,
            timeout=10,
            password=int(comm_key),
            force_udp=False,
            ommit_ping=False,
        ).connect()
    except Exception as error:
        raise ConnectionError(f"Could not connect to {ip}:{port}: {error}") from error
    return connection


def device_users(connection):
    return [
        {
            "employeeId": str(user.user_id),
            "name": str(user.name or "").strip() or f"Employee {user.user_id}",
        }
        for user in connection.get_users()
    ]


def handle(request):
    app = initialize_firebase(request.get("serviceAccountPath"))
    verify_admin(request, app)
    operation = request.get("op")

    if operation == "verify-admin":
        return {"verified": True}

    if operation == "create-employee":
        return create_employee(request, app)

    connection = connect(request)
    try:
        if operation == "test-device":
            return {"connected": True}
        if operation == "scan-users":
            return {"users": device_users(connection)}
        if operation == "fetch-records":
            start = date.fromisoformat(request["startDate"])
            end = date.fromisoformat(request["endDate"])
            if end < start:
                raise ValueError("The end date must be on or after the start date.")
            logs = []
            for record in connection.get_attendance():
                record_date = record.timestamp.date()
                if start <= record_date <= end:
                    logs.append({
                        "employeeId": str(record.user_id),
                        "date": record.timestamp.strftime("%Y-%m-%d"),
                        "time": record.timestamp.strftime("%H:%M"),
                    })
            return {"records": logs}
        raise ValueError("Unsupported device operation.")
    finally:
        connection.disconnect()


def create_employee(request, app):
    from firebase_admin import auth, firestore

    employee_id = str(request.get("employeeId", "")).strip()
    full_name = str(request.get("fullName", "")).strip()
    brand = str(request.get("brand", "")).strip().lower()
    department = str(request.get("department", "")).strip()
    manager_uid = str(request.get("managerUid", "")).strip()
    username = str(request.get("username", "")).strip().lower()
    password = request.get("password", "")
    if not employee_id or not full_name or not username or not manager_uid:
        raise ValueError("Employee ID, full name, login username, and manager are required.")
    if len(department) > 100:
        raise ValueError("Department must be 100 characters or fewer.")
    if brand not in {"gateworx", "gatelock"}:
        raise ValueError("Choose a valid company brand.")
    if len(password) < 6:
        raise ValueError("Temporary passwords must be at least 6 characters.")
    if any(char not in "abcdefghijklmnopqrstuvwxyz0123456789._-" for char in username):
        raise ValueError("Login username can contain lowercase letters, numbers, dots, underscores, and hyphens.")

    db = firestore.client(app=app)
    existing = list(db.collection("users").where("employeeId", "==", employee_id).limit(1).stream())
    if existing:
        raise ValueError(f"Employee ID {employee_id} already has a Firestore user profile.")
    manager = db.collection("users").document(manager_uid).get()
    manager_profile = (manager.to_dict() or {}) if manager.exists else {}
    if manager_profile.get("role") != "manager":
        raise ValueError("Select a valid existing manager account.")
    email = f"{username}@attendance.local"
    try:
        auth.get_user_by_email(email, app=app)
    except auth.UserNotFoundError:
        pass
    else:
        raise ValueError(f"The login username {username} is already in use.")

    user = auth.create_user(
        email=email,
        password=password,
        display_name=full_name,
        app=app,
    )
    try:
        db.collection("users").document(user.uid).set({
            "fullName": full_name,
            "brand": brand,
            "department": department,
            "employeeId": employee_id,
            "managerUid": manager_uid,
            "username": username,
            "role": "employee",
            "mustChangePassword": True,
        })
    except Exception:
        auth.delete_user(user.uid, app=app)
        raise
    return {"uid": user.uid, "username": username, "employeeId": employee_id}


def main():
    try:
        request = json.loads(sys.stdin.read())
        respond(ok=True, **handle(request))
    except Exception as error:
        respond(ok=False, error=str(error))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
