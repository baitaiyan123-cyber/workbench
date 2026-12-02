def test_password_hash_is_not_plaintext():
    from agent_workbench.auth import hash_password, verify_password

    password = "correct horse battery staple"
    hashed = hash_password(password)

    assert hashed != password
    assert verify_password(password, hashed)
    assert not verify_password("wrong password", hashed)


def test_session_token_hash_is_deterministic():
    from agent_workbench.auth import hash_token

    assert hash_token("abc") == hash_token("abc")
    assert hash_token("abc") != hash_token("def")

