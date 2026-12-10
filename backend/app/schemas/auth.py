from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, EmailStr, Field, model_validator

REGISTER_PASSWORD_MIN_LENGTH = 8
REGISTER_PASSWORD_MAX_LENGTH = 32


class UserRegister(BaseModel):
    username: str = Field(
        min_length=4, max_length=20, pattern=r"^[a-zA-Z0-9]+(?:_[a-zA-Z0-9]+)*$"
    )

    email: EmailStr

    password: str = Field(
        min_length=REGISTER_PASSWORD_MIN_LENGTH, max_length=REGISTER_PASSWORD_MAX_LENGTH
    )
    password_confirm: str

    @model_validator(mode="after")
    def check_passwords(self):
        if self.password != self.password_confirm:
            raise ValueError("Пароли не совпадают")
        return self


def registration_validation_message(
    location: tuple[str | int, ...], error_type: str
) -> str:
    if error_type == "missing":
        if len(location) > 1:
            return "Заполните обязательное поле."
        return "Передайте данные регистрации."
    if error_type == "string_type":
        return "Введите текст."

    field = location[1] if len(location) > 1 else None
    if field == "username":
        if error_type in {"string_too_short", "string_too_long"}:
            return "Имя пользователя должно содержать от 4 до 20 символов."
        if error_type == "string_pattern_mismatch":
            return "Допустимы латинские буквы, цифры и одиночные подчёркивания между ними."
    if field == "email" and error_type == "value_error":
        return "Введите корректный адрес электронной почты."
    if field == "password" and error_type in {"string_too_short", "string_too_long"}:
        return (
            f"Пароль должен содержать от {REGISTER_PASSWORD_MIN_LENGTH} "
            f"до {REGISTER_PASSWORD_MAX_LENGTH} символов."
        )
    if field is None and error_type == "value_error":
        return "Пароли не совпадают."
    return "Проверьте данные регистрации."


class UserRegisterResponse(BaseModel):
    username: str
    email: EmailStr


class UserLogin(BaseModel):
    identifier: str = Field(min_length=1, max_length=254)
    password: str = Field(min_length=1, max_length=128)
    remember_me: bool = False


class TokenResponse(BaseModel):
    access_token: str
    token_type: Literal["bearer"] = "bearer"


class CurrentUserResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    username: str
    email: EmailStr
    role: Literal["user", "admin"] = "user"
