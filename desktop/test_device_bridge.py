import sys
import types
import unittest
from datetime import datetime
from unittest.mock import Mock, patch

from device_bridge import create_employee, handle


class DeviceBridgeTests(unittest.TestCase):
    def test_fetch_filters_records_to_inclusive_date_range_and_disconnects(self):
        connection = Mock()
        connection.get_attendance.return_value = [
            types.SimpleNamespace(user_id="101", timestamp=datetime(2026, 12, 1, 8, 30)),
            types.SimpleNamespace(user_id="101", timestamp=datetime(2026, 12, 2, 9, 15)),
            types.SimpleNamespace(user_id="202", timestamp=datetime(2026, 12, 3, 17, 45)),
            types.SimpleNamespace(user_id="101", timestamp=datetime(2026, 12, 4, 10, 0)),
        ]
        request = {
            "op": "fetch-records",
            "serviceAccountPath": "selected-locally.json",
            "adminToken": "verified-in-test",
            "startDate": "2026-12-02",
            "endDate": "2026-12-03",
        }
        with patch("device_bridge.initialize_firebase", return_value=object()), \
                patch("device_bridge.verify_admin"), \
                patch("device_bridge.connect", return_value=connection):
            result = handle(request)

        self.assertEqual(result["records"], [
            {"employeeId": "101", "date": "2026-12-02", "time": "09:15"},
            {"employeeId": "202", "date": "2026-12-03", "time": "17:45"},
        ])
        connection.disconnect.assert_called_once()

    def test_rejects_non_admin_before_connecting_to_device(self):
        with patch("device_bridge.initialize_firebase", return_value=object()), \
                patch("device_bridge.verify_admin", side_effect=PermissionError("not admin")), \
                patch("device_bridge.connect") as connect_device:
            with self.assertRaisesRegex(PermissionError, "not admin"):
                handle({"op": "scan-users", "serviceAccountPath": "selected-locally.json"})
        connect_device.assert_not_called()

    def test_scan_returns_device_ids_and_fallback_names(self):
        connection = Mock()
        connection.get_users.return_value = [
            types.SimpleNamespace(user_id=101, name="Amr"),
            types.SimpleNamespace(user_id=202, name=""),
        ]
        request = {
            "op": "scan-users",
            "serviceAccountPath": "selected-locally.json",
            "adminToken": "verified-in-test",
        }
        with patch("device_bridge.initialize_firebase", return_value=object()), \
                patch("device_bridge.verify_admin"), \
                patch("device_bridge.connect", return_value=connection):
            result = handle(request)

        self.assertEqual(result["users"], [
            {"employeeId": "101", "name": "Amr"},
            {"employeeId": "202", "name": "Employee 202"},
        ])
        connection.disconnect.assert_called_once()

    def test_employee_provisioning_creates_auth_user_and_password_change_profile(self):
        auth = types.ModuleType("firebase_admin.auth")
        auth.UserNotFoundError = type("UserNotFoundError", (Exception,), {})
        auth.get_user_by_email = Mock(side_effect=auth.UserNotFoundError())
        auth.create_user = Mock(return_value=types.SimpleNamespace(uid="firebase-uid"))
        auth.delete_user = Mock()

        user_collection = Mock()
        user_collection.where.return_value.limit.return_value.stream.return_value = []
        manager_document = Mock()
        manager_document.get.return_value.exists = True
        manager_document.get.return_value.to_dict.return_value = {"role": "manager"}
        user_document = Mock()
        user_collection.document.side_effect = lambda uid: {
            "manager-uid": manager_document,
            "firebase-uid": user_document,
        }[uid]
        firestore = types.ModuleType("firebase_admin.firestore")
        firestore.client = Mock(return_value=Mock(collection=Mock(return_value=user_collection)))
        firebase_admin = types.ModuleType("firebase_admin")
        firebase_admin.auth = auth
        firebase_admin.firestore = firestore

        request = {
            "employeeId": "101",
            "fullName": "Amr",
            "brand": "gateworx",
            "department": "Technical",
            "managerUid": "manager-uid",
            "username": "101",
            "password": "temporary-password",
        }
        with patch.dict(sys.modules, {
            "firebase_admin": firebase_admin,
            "firebase_admin.auth": auth,
            "firebase_admin.firestore": firestore,
        }):
            result = create_employee(request, object())

        auth.create_user.assert_called_once_with(
            email="101@attendance.local",
            password="temporary-password",
            display_name="Amr",
            app=unittest.mock.ANY,
        )
        user_document.set.assert_called_once_with({
            "fullName": "Amr",
            "brand": "gateworx",
            "department": "Technical",
            "employeeId": "101",
            "managerUid": "manager-uid",
            "username": "101",
            "role": "employee",
            "mustChangePassword": True,
        })
        self.assertEqual(result["uid"], "firebase-uid")
        self.assertEqual(result["username"], "101")

    def test_employee_provisioning_rejects_unknown_manager(self):
        auth = types.ModuleType("firebase_admin.auth")
        auth.UserNotFoundError = type("UserNotFoundError", (Exception,), {})
        auth.create_user = Mock()
        user_collection = Mock()
        user_collection.where.return_value.limit.return_value.stream.return_value = []
        manager_document = Mock()
        manager_document.get.return_value.exists = True
        manager_document.get.return_value.to_dict.return_value = {"role": "employee"}
        user_collection.document.return_value = manager_document
        firestore = types.ModuleType("firebase_admin.firestore")
        firestore.client = Mock(return_value=Mock(collection=Mock(return_value=user_collection)))
        firebase_admin = types.ModuleType("firebase_admin")
        firebase_admin.auth = auth
        firebase_admin.firestore = firestore

        request = {
            "employeeId": "101",
            "fullName": "Amr",
            "brand": "gateworx",
            "department": "Technical",
            "managerUid": "not-a-manager",
            "username": "101",
            "password": "temporary-password",
        }
        with patch.dict(sys.modules, {
            "firebase_admin": firebase_admin,
            "firebase_admin.auth": auth,
            "firebase_admin.firestore": firestore,
        }):
            with self.assertRaisesRegex(ValueError, "valid existing manager"):
                create_employee(request, object())

        auth.create_user.assert_not_called()


if __name__ == "__main__":
    unittest.main()
