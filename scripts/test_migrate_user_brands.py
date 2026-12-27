import unittest

from migrate_user_brands import resolve_brand


class ResolveBrandTests(unittest.TestCase):
    def test_existing_gateworx_assignments_are_preserved(self):
        for name in (
            "Admin",
            "AMR",
            "shimaa Abbas",
            "abdelrahman",
            "M@raafat",
            "mohamed magdy",
            "Mai",
            "Menna",
            "Doaa",
            "shimaa Elsayed",
        ):
            with self.subTest(name=name):
                self.assertEqual(resolve_brand({"fullName": name, "role": "employee"}), "gateworx")

    def test_admins_use_gateworx(self):
        self.assertEqual(resolve_brand({"fullName": "Admin User", "role": "admin"}), "gateworx")

    def test_elrouby_is_gatelock_by_name_or_username(self):
        self.assertEqual(resolve_brand({"fullName": "Elrouby", "role": "employee"}), "gatelock")
        self.assertEqual(resolve_brand({"fullName": "Elrouby", "role": "admin"}), "gatelock")
        self.assertEqual(
            resolve_brand({"fullName": "Employee", "username": "elrouby", "role": "employee"}),
            "gatelock",
        )

    def test_other_users_default_to_gatelock(self):
        self.assertEqual(resolve_brand({"fullName": "Another employee", "role": "manager"}), "gatelock")


if __name__ == "__main__":
    unittest.main()
