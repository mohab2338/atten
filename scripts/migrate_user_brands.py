#!/usr/bin/env python3
"""Preview or migrate Firestore user profiles to explicit company brand values."""

import argparse
import unicodedata
from pathlib import Path

EXPECTED_PROJECT_ID = "attendance-2a8f8"
BATCH_SIZE = 400
ELROUBY_NAME = "elrouby"
GATEWORX_NAMES = {
    "admin",
    "amr",
    "shimaa abbas",
    "abdelrahman",
    "m@raafat",
    "mohamed magdy",
    "mai",
    "menna",
    "doaa",
    "shimaa elsayed",
}


def normalize(value):
    return " ".join(unicodedata.normalize("NFKC", str(value or "")).strip().lower().split())


def is_elrouby(profile):
    for key in ("fullName", "username", "email"):
        value = normalize(profile.get(key))
        if key == "email":
            value = value.partition("@")[0]
        if value == ELROUBY_NAME or ELROUBY_NAME in value.split():
            return True
    return False


def resolve_brand(profile):
    if normalize(profile.get("role")) == "admin":
        return "gateworx"
    if is_elrouby(profile):
        return "gatelock"
    if normalize(profile.get("fullName")) in GATEWORX_NAMES:
        return "gateworx"
    return "gatelock"


def display_name(profile, document_id):
    name = str(profile.get("fullName") or "").strip()
    return name or f"(unnamed user {document_id})"


def main():
    parser = argparse.ArgumentParser(
        description=(
            "Set every Firestore users/{uid}.brand field. Without --apply, "
            "the script only previews the planned changes."
        )
    )
    parser.add_argument(
        "--service-account",
        required=True,
        type=Path,
        help="Path to the Firebase service-account JSON file (the file is not copied).",
    )
    parser.add_argument(
        "--apply",
        action="store_true",
        help="Write the planned brand values. Without this flag, only preview.",
    )
    args = parser.parse_args()

    if not args.service_account.is_file():
        parser.error("The service-account path must point to an existing JSON file.")

    import firebase_admin
    from firebase_admin import credentials, firestore

    app = firebase_admin.initialize_app(
        credentials.Certificate(str(args.service_account)),
        name="attendance-user-brand-migration",
    )
    project_id = app.project_id
    if project_id != EXPECTED_PROJECT_ID:
        firebase_admin.delete_app(app)
        raise ValueError(
            f"The service account belongs to project {project_id!r}; "
            f"expected {EXPECTED_PROJECT_ID!r}. No user documents were changed."
        )

    database = firestore.client(app=app)
    documents = list(database.collection("users").stream())
    if not documents:
        firebase_admin.delete_app(app)
        raise RuntimeError(f"No user documents were found in project {EXPECTED_PROJECT_ID}.")

    planned = []
    for document in documents:
        profile = document.to_dict() or {}
        brand = resolve_brand(profile)
        current_brand = normalize(profile.get("brand"))
        planned.append((document, profile, current_brand, brand))

    changes = [item for item in planned if item[2] != item[3]]
    print(f"Project: {EXPECTED_PROJECT_ID}")
    print(f"User documents found: {len(documents)}")
    print(f"Brand values to update: {len(changes)}")
    print()
    for document, profile, current_brand, brand in planned:
        status = "UPDATE" if current_brand != brand else "KEEP"
        current = current_brand or "(missing)"
        print(
            f"{status:6} {display_name(profile, document.id)}"
            f" | role={normalize(profile.get('role')) or '(missing)'}"
            f" | {current} -> {brand}"
        )

    if not args.apply:
        print("\nPreview only; no Firestore data was changed.")
        print("Review the assignments, then rerun with --apply to write them.")
        firebase_admin.delete_app(app)
        return

    for offset in range(0, len(changes), BATCH_SIZE):
        batch = database.batch()
        for document, _, _, brand in changes[offset : offset + BATCH_SIZE]:
            batch.update(document.reference, {"brand": brand})
        batch.commit()

    print(f"\nUpdated {len(changes)} user document(s).")
    firebase_admin.delete_app(app)


if __name__ == "__main__":
    main()
