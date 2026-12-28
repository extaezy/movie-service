from datetime import UTC, datetime
from typing import Annotated

from pydantic import (
    AfterValidator,
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    HttpUrl,
    StringConstraints,
    field_validator,
)

from app.core.catalog import MOSCOW_TIMEZONE

MIN_PUBLICATION_DATE = datetime(2000, 1, 1, tzinfo=MOSCOW_TIMEZONE)


def validate_critic_text(value: str) -> str:
    if "\x00" in value:
        raise ValueError("Текст не должен содержать нулевой символ")
    return value


CriticText = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1),
    AfterValidator(validate_critic_text),
]
ReviewLanguage = Annotated[
    str, StringConstraints(min_length=2, max_length=2, pattern=r"^[a-z]{2}$")
]


class CriticReviewCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    movie_id: int = Field(ge=1, le=2147483647, strict=True)
    source_name: CriticText
    critic_name: CriticText | None = None
    language: ReviewLanguage
    external_url: HttpUrl
    title: CriticText | None = None
    excerpt: CriticText
    published_at: AwareDatetime | None = None

    @field_validator("published_at")
    @classmethod
    def validate_publication_date(cls, value: datetime | None) -> datetime | None:
        if value is not None and not MIN_PUBLICATION_DATE <= value <= datetime.now(UTC):
            raise ValueError(
                "Укажите дату публикации с 1 января 2000 года по текущий момент"
            )
        return value

    @field_validator("source_name")
    @classmethod
    def validate_manual_source(cls, value: str) -> str:
        if " ".join(value.casefold().split()) in {
            "nyt",
            "nytimes",
            "new york times",
            "the new york times",
        }:
            raise ValueError(
                "Рецензии NYT загружаются автоматически. Выберите другой источник"
            )
        return value

    @field_validator("external_url")
    @classmethod
    def validate_publication_url(cls, value: HttpUrl) -> HttpUrl:
        if value.username is not None or value.password is not None:
            raise ValueError("Ссылка не должна содержать логин и пароль")
        host = (value.host or "").lower().rstrip(".")
        if host == "nytimes.com" or host.endswith(".nytimes.com"):
            raise ValueError(
                "Рецензии NYT загружаются автоматически. Укажите публикацию другого источника"
            )
        return value


class CriticSourceResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    website_url: str | None


class CriticAuthorResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str


class CriticReviewResponse(BaseModel):
    id: int
    movie_id: int
    source: CriticSourceResponse
    critic: CriticAuthorResponse | None
    language: str
    external_url: str
    title: str | None
    excerpt: str
    published_at: datetime | None


class CriticReviewPage(BaseModel):
    page: int
    page_size: int
    total_results: int
    total_pages: int
    results: list[CriticReviewResponse]


class CriticReviewImportResult(BaseModel):
    movie_id: int
    fetched: int = 0
    imported: int = 0
    skipped_existing: int = 0
    skipped_unmatched: int = 0


class CriticReviewImportResponse(BaseModel):
    source: str = "nyt"
    imported: int
    results: list[CriticReviewImportResult]
