"""API 输入模型。"""
from __future__ import annotations

from typing import Any
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field


def _uid() -> str:
    return uuid4().hex[:10]


class PageIn(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: str = Field(default_factory=_uid)
    page_no: int | None = None
    label: str = ""
    title: str = ""
    text: str = ""
    sections: list[dict[str, Any]] = Field(default_factory=list)
    confidence: float = 1.0
    low_confidence_lines: list[dict[str, Any]] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)
    image_url: str | None = None


class MaterialIn(BaseModel):
    model_config = ConfigDict(extra="ignore")

    title: str = "未命名材料"
    source_type: str = "text"
    pages: list[PageIn] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)


class GenerateOptions(BaseModel):
    model_config = ConfigDict(extra="ignore")

    grade: str = "自动"
    duration: int = 25
    focus: str = ""
    force_demo: bool = False


class GenerateRequest(BaseModel):
    material_id: str
    options: GenerateOptions = Field(default_factory=GenerateOptions)


class GradeRequest(BaseModel):
    """首次作答：answer=学生作答，reply 为空。
    继续追问：answer=最初作答，reply=学生针对追问的补充，history=此前对话。
    """

    answer: str = ""
    reply: str | None = None
    history: list[dict[str, Any]] = Field(default_factory=list)
    selected_index: int | None = None


class PackPatch(BaseModel):
    model_config = ConfigDict(extra="ignore")

    title: str | None = None
    subtitle: str | None = None
    overview: str | None = None
    objectives: list[Any] | None = None
    key_points: list[Any] | None = None
    misconceptions: list[Any] | None = None
    cases: list[Any] | None = None
    activities: list[Any] | None = None
    questions: list[Any] | None = None
    summary: dict[str, Any] | None = None
    teacher_notes: dict[str, Any] | None = None
    lesson_flow: list[Any] | None = None
    review_status: str | None = None
    review_note: str | None = None


class LLMSettingsIn(BaseModel):
    """页面“接入大模型”提交的内容（测试连接时同一结构，可只填部分字段）。"""

    model_config = ConfigDict(extra="ignore")

    provider: str | None = None
    api_key: str | None = None
    base_url: str | None = None
    model: str | None = None
    vision_model: str | None = None
