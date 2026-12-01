"""Prints a new TOKEN_ENCRYPTION_KEY for .env.  Run: python -m workers.genkey"""
from cryptography.fernet import Fernet

print(Fernet.generate_key().decode())
