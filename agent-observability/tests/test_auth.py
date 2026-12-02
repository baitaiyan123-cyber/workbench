from agent_observability.auth import hash_password, normalize_email, verify_password


def test_password_hash_is_not_plaintext():
    hashed = hash_password("correct-password")
    assert hashed != "correct-password"
    assert verify_password("correct-password", hashed)
    assert not verify_password("wrong-password", hashed)


def test_email_is_normalized():
    assert normalize_email("  User@Example.COM ") == "user@example.com"
