"""
AI Module Type Definitions

Pydantic models for AI-native UI Bridge functionality.
"""

from __future__ import annotations

from enum import Enum
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

from .diagnostics import UiBridgeErrorCode
from .observation import UnknownCode
from .types import ActionErrorCodeValue, ElementState

# ============================================================================
# Search Types
# ============================================================================


class SearchCriteria(BaseModel):
    """Criteria for searching elements using multiple strategies."""

    text: str | None = None
    text_contains: str | None = Field(default=None, alias="textContains")
    accessible_name: str | None = Field(default=None, alias="accessibleName")
    role: str | None = None
    type: str | None = None
    near: str | None = None
    within: str | None = None
    fuzzy: bool | None = True
    fuzzy_threshold: float | None = Field(default=None, alias="fuzzyThreshold")
    id_pattern: str | None = Field(default=None, alias="idPattern")
    placeholder: str | None = None
    title: str | None = None

    model_config = {"populate_by_name": True}


class SearchScores(BaseModel):
    """Match scores by strategy."""

    text: float | None = None
    accessibility: float | None = None
    role: float | None = None
    spatial: float | None = None
    fuzzy: float | None = None


class AIDiscoveredElement(BaseModel):
    """Element with AI-generated metadata and descriptions."""

    id: str
    type: str
    label: str | None = None
    tag_name: str = Field(alias="tagName")
    role: str | None = None
    accessible_name: str | None = Field(None, alias="accessibleName")
    actions: list[str]
    state: ElementState
    registered: bool
    description: str
    aliases: list[str]
    purpose: str | None = None
    parent_context: str | None = Field(None, alias="parentContext")
    suggested_actions: list[str] = Field(alias="suggestedActions")
    semantic_type: str | None = Field(None, alias="semanticType")
    label_text: str | None = Field(None, alias="labelText")
    placeholder: str | None = None
    title: str | None = None
    aria_description: str | None = Field(None, alias="ariaDescription")

    model_config = {"populate_by_name": True}


class SearchResult(BaseModel):
    """Result from a search operation."""

    element: AIDiscoveredElement
    confidence: float
    match_reasons: list[str] = Field(alias="matchReasons")
    scores: SearchScores

    model_config = {"populate_by_name": True}


class SearchResponse(BaseModel):
    """Response from search operations."""

    results: list[SearchResult]
    best_match: SearchResult | None = Field(None, alias="bestMatch")
    scanned_count: int = Field(alias="scannedCount")
    duration_ms: float = Field(alias="durationMs")
    criteria: SearchCriteria
    timestamp: int

    model_config = {"populate_by_name": True}


# ============================================================================
# NL Action Types
# ============================================================================


class NLActionRequest(BaseModel):
    """Natural language action request."""

    instruction: str
    context: str | None = None
    timeout: int | None = None
    confidence_threshold: float | None = Field(default=None, alias="confidenceThreshold")

    model_config = {"populate_by_name": True}


class StructuredFailureInfo(BaseModel):
    """Structured failure information for NL actions."""

    error_code: str = Field(alias="errorCode")
    message: str
    element_id: str | None = Field(None, alias="elementId")
    selectors_tried: list[str] | None = Field(None, alias="selectorsTried")
    partial_matches: list[PartialMatchInfo] | None = Field(None, alias="partialMatches")
    element_state: ElementState | None = Field(None, alias="elementState")
    screenshot_context: str | None = Field(None, alias="screenshotContext")
    suggested_actions: list[RecoverySuggestionInfo] | None = Field(None, alias="suggestedActions")
    retry_recommended: bool = Field(False, alias="retryRecommended")
    context: dict[str, Any] | None = None
    duration_ms: float | None = Field(None, alias="durationMs")
    timeout_ms: float | None = Field(None, alias="timeoutMs")

    model_config = {"populate_by_name": True}


class PartialMatchInfo(BaseModel):
    """Information about a partial element match."""

    element_id: str = Field(alias="elementId")
    confidence: float
    reason: str
    type: str
    description: str | None = None

    model_config = {"populate_by_name": True}


class RecoverySuggestionInfo(BaseModel):
    """Recovery suggestion information."""

    suggestion: str
    command: str | None = None
    confidence: float
    retryable: bool

    model_config = {"populate_by_name": True}


class NLActionResponse(BaseModel):
    """Response from executing a natural language action."""

    success: bool
    executed_action: str = Field(alias="executedAction")
    element_used: AIDiscoveredElement = Field(alias="elementUsed")
    confidence: float
    element_state: ElementState = Field(alias="elementState")
    duration_ms: float = Field(alias="durationMs")
    timestamp: int
    error: str | None = None
    error_code: str | None = Field(None, alias="errorCode")
    suggestions: list[str] | None = None
    alternatives: list[SearchResult] | None = None
    failure_info: StructuredFailureInfo | None = Field(None, alias="failureInfo")
    # How the action was actuated, as on ``ActionResponse``.
    actuation: dict[str, Any] | None = None

    model_config = {"populate_by_name": True}

    def is_element_not_found(self) -> bool:
        """Check if failure is due to element not found."""
        if self.failure_info:
            return self.failure_info.error_code == "ELEMENT_NOT_FOUND"
        return self.error_code == "ELEMENT_NOT_FOUND"

    def is_element_not_visible(self) -> bool:
        """Check if failure is due to element not visible."""
        if self.failure_info:
            return self.failure_info.error_code == "ELEMENT_NOT_VISIBLE"
        return self.error_code == "ELEMENT_NOT_VISIBLE"

    def is_element_not_enabled(self) -> bool:
        """Check if failure is due to element being disabled."""
        if self.failure_info:
            return self.failure_info.error_code == "ELEMENT_NOT_ENABLED"
        return self.error_code == "ELEMENT_DISABLED" or self.error_code == "ELEMENT_NOT_ENABLED"

    def is_low_confidence(self) -> bool:
        """Check if failure is due to low confidence match."""
        if self.failure_info:
            return self.failure_info.error_code == "LOW_CONFIDENCE"
        return self.error_code == "LOW_CONFIDENCE"

    def is_timeout(self) -> bool:
        """Check if failure is due to timeout."""
        if self.failure_info:
            return self.failure_info.error_code == "ACTION_TIMEOUT"
        return self.error_code == "ACTION_TIMEOUT"

    def is_retryable(self) -> bool:
        """Check if the action should be retried."""
        if self.failure_info:
            return self.failure_info.retry_recommended
        # Default retryable error codes
        retryable_codes = {"ACTION_TIMEOUT", "ELEMENT_NOT_VISIBLE", "LOW_CONFIDENCE"}
        return self.error_code in retryable_codes if self.error_code else False

    def get_suggestions(self) -> list[str]:
        """Get all recovery suggestions."""
        if self.failure_info and self.failure_info.suggested_actions:
            return [a.suggestion for a in self.failure_info.suggested_actions]
        return self.suggestions or []

    def get_best_suggestion(self) -> str | None:
        """Get the highest confidence recovery suggestion."""
        if self.failure_info and self.failure_info.suggested_actions:
            best = max(self.failure_info.suggested_actions, key=lambda a: a.confidence)
            return best.suggestion
        if self.suggestions:
            return self.suggestions[0]
        return None

    def get_partial_matches(self) -> list[PartialMatchInfo]:
        """Get information about partial matches that were found."""
        if self.failure_info and self.failure_info.partial_matches:
            return self.failure_info.partial_matches
        return []

    def get_alternatives_summary(self) -> list[str]:
        """Get a summary of alternative elements that could be used."""
        summaries = []
        if self.alternatives:
            for alt in self.alternatives[:5]:
                summaries.append(f"{alt.element.description} (confidence: {alt.confidence:.0%})")
        return summaries


# ============================================================================
# Assertion Types
# ============================================================================


class AssertionType(str, Enum):
    """Types of assertions that can be made about elements."""

    VISIBLE = "visible"
    HIDDEN = "hidden"
    ENABLED = "enabled"
    DISABLED = "disabled"
    FOCUSED = "focused"
    CHECKED = "checked"
    UNCHECKED = "unchecked"
    HAS_TEXT = "hasText"
    CONTAINS_TEXT = "containsText"
    HAS_VALUE = "hasValue"
    HAS_CLASS = "hasClass"
    EXISTS = "exists"
    NOT_EXISTS = "notExists"
    COUNT = "count"
    ATTRIBUTE = "attribute"
    CSS_PROPERTY = "cssProperty"
    CSS_PROPERTY_IN_SET = "cssPropertyInSet"
    CSS_PROPERTY_RANGE = "cssPropertyRange"
    TOKEN_COMPLIANCE = "tokenCompliance"
    NO_OVERLAP = "noOverlap"
    MIN_SPACING = "minSpacing"


class AssertionRange(BaseModel):
    """Range bounds for a ``cssPropertyRange`` assertion (TS ``{ min?, max? }``)."""

    min: float | None = None
    max: float | None = None


class AssertionRequest(BaseModel):
    """Assertion request."""

    target: str | SearchCriteria
    type: AssertionType
    expected: Any | None = None
    attribute_name: str | None = Field(default=None, alias="attributeName")
    property_name: str | None = Field(default=None, alias="propertyName")
    allowed_values: list[str] | None = Field(default=None, alias="allowedValues")
    """Allowed values (for ``cssPropertyInSet``)."""
    range: AssertionRange | None = None
    """Range bounds (for ``cssPropertyRange``)."""
    token_path: str | None = Field(default=None, alias="tokenPath")
    """Design-token path (for ``tokenCompliance``, e.g. ``"colors.primary"``)."""
    timeout: int | None = None
    message: str | None = None
    fuzzy: bool | None = None
    related_target: str | SearchCriteria | None = Field(default=None, alias="relatedTarget")
    """The second element a spatial check (``noOverlap``, ``minSpacing``) compares with.

    Required for those two: the SDK refuses a spatial check without one (or with
    search criteria that select nothing) as ``unknown`` / ``UB-VALIDATION-ERROR``.
    A ``SearchCriteria`` here sends ``fuzzy: true`` unless set, as for every target.
    """
    min_gap: float | None = Field(default=None, alias="minGap")
    """Minimum gap in pixels between the two elements (for ``minSpacing``)."""

    model_config = {"populate_by_name": True}


AssertionOutcome = Literal["passed", "failed", "unknown"]
"""The three-valued verdict of one check (TS ``AssertionOutcome``).

``failed`` = the check read the value it judges and the value was wrong.
``unknown`` = the check could NOT look, so it neither passed nor failed; it is
never a pass. Only ``passed`` passes a gate.
"""


class OutcomeCounts(BaseModel):
    """How many verdicts landed in each outcome (TS ``OutcomeCounts``)."""

    passed: int
    failed: int
    unknown: int


class AssertionSearchDetails(BaseModel):
    """Element-lookup metadata on an assertion result (TS ``searchDetails``)."""

    confidence: float
    match_reasons: list[str] = Field(alias="matchReasons")
    candidate_count: int = Field(alias="candidateCount")

    model_config = {"populate_by_name": True}


def _coerce_unknown_code(v: Any) -> Any:
    """A known ``UnknownCode`` as the enum; one this build does not know stays a ``str``.

    A newer SDK may add a code. Refusing it would lose the whole verdict, so it
    passes through, as ``failure_code`` does for a diagnostic code.
    """
    if isinstance(v, str):
        try:
            return UnknownCode(v)
        except ValueError:
            return v
    return v


class AssertionResult(BaseModel):
    """Assertion result."""

    outcome: AssertionOutcome
    """The verdict, three-valued. Only ``"passed"`` is a pass.

    An ``unknown`` check could not look: nothing was registered
    (``producer_not_run``), no live DOM node or layout rect (``input_missing``),
    a property the engine does not compute, a request naming nothing to compare
    (``no_expectation``), a value a redaction boundary withholds or a check a
    batch's ``stopOnFailure`` skipped (``not_attempted_by_policy``). It is not a
    failure of the page and never a pass: it carries no ``actual``, and
    ``code`` / ``unknown_detail`` say why.
    """
    code: UnknownCode | str | None = None
    """Present iff ``outcome == "unknown"``: why the check could not look."""
    unknown_detail: str | None = Field(None, alias="unknownDetail")
    """Present iff ``outcome == "unknown"``: the human-readable why, beside ``code``."""
    target: str
    target_description: str = Field(alias="targetDescription")
    expected: Any = None
    """What the check expected. Absent on the wire when the request named none."""
    actual: Any = None
    """What was measured. Absent on the wire for an ``unknown`` check, which has no value."""
    failure_reason: str | None = Field(None, alias="failureReason")
    failure_code: ActionErrorCodeValue | None = Field(None, alias="failureCode")
    """Stable machine-readable diagnostic code, set on every result that did not pass.

    A ``UB-ASSERT-*`` code for a ``failed`` check (one that compared a value); the
    ``UB-OBS-*`` code of ``code`` for an ``unknown`` one; or
    ``UB-VALIDATION-ERROR`` when the request named nothing it could compare
    (e.g. ``noOverlap`` / ``minSpacing`` without a ``related_target``). A known
    code is promoted to ``UiBridgeErrorCode``; one this build does not know
    stays a ``str``.
    """
    suggestion: str | None = None
    element_state: ElementState | None = Field(None, alias="elementState")
    search_details: AssertionSearchDetails | None = Field(None, alias="searchDetails")
    """How the target was resolved: match confidence, reasons, candidate count."""
    duration_ms: float = Field(alias="durationMs")
    timestamp: int

    model_config = {"populate_by_name": True}

    @field_validator("code", mode="before")
    @classmethod
    def _coerce_code(cls, v: Any) -> Any:
        """Promote a known UnknownCode; pass one a newer SDK added through as ``str``."""
        return _coerce_unknown_code(v)

    @field_validator("failure_code", mode="before")
    @classmethod
    def _coerce_failure_code(cls, v: Any) -> Any:
        """Promote a known code to the enum; pass an unrecognised one through."""
        if isinstance(v, str):
            try:
                return UiBridgeErrorCode(v)
            except ValueError:
                return v
        return v


class BatchAssertionRequest(BaseModel):
    """Batch assertion request."""

    assertions: list[AssertionRequest]
    mode: str  # 'all' | 'any'
    stop_on_failure: bool | None = Field(default=None, alias="stopOnFailure")

    model_config = {"populate_by_name": True}


class BatchAssertionResult(BaseModel):
    """Batch assertion result: the fold of its results.

    An ``all`` batch folds any ``failed`` -> ``failed``; else any ``unknown`` ->
    ``unknown``; else ``passed``. An ``any`` batch folds any ``passed`` ->
    ``passed``; else any ``unknown`` -> ``unknown``; else ``failed``. An EMPTY
    batch is ``unknown`` with ``unknown_codes == [no_results]`` in either mode:
    nothing was checked, so nothing was shown to hold.
    """

    outcome: AssertionOutcome
    """The folded verdict. Only ``"passed"`` passes a gate."""
    results: list[AssertionResult]
    """One result per requested assertion; under ``stopOnFailure`` the skipped
    ones are ``unknown`` / ``not_attempted_by_policy``."""
    outcome_counts: OutcomeCounts = Field(alias="outcomeCounts")
    """How many results landed in each outcome."""
    unknown_codes: list[UnknownCode | str] = Field(alias="unknownCodes")
    """The distinct ``code``s of the ``unknown`` results, in first-seen order;
    ``[no_results]`` for an empty batch, ``[]`` when nothing was unknown."""
    duration_ms: float = Field(alias="durationMs")
    timestamp: int

    model_config = {"populate_by_name": True}

    @field_validator("unknown_codes", mode="before")
    @classmethod
    def _coerce_unknown_codes(cls, v: Any) -> Any:
        """Promote each known UnknownCode; pass one a newer SDK added through as ``str``."""
        if isinstance(v, list):
            return [_coerce_unknown_code(code) for code in v]
        return v


# ============================================================================
# Semantic Snapshot Types
# ============================================================================


class PageContext(BaseModel):
    """Page context information."""

    url: str
    title: str
    page_type: str | None = Field(None, alias="pageType")
    active_modals: list[str] = Field(alias="activeModals")
    focused_element: str | None = Field(None, alias="focusedElement")
    navigation: list[str] | None = None

    model_config = {"populate_by_name": True}


class FormFieldState(BaseModel):
    """Form field state."""

    id: str
    label: str
    type: str
    value: str
    valid: bool
    error: str | None = None
    required: bool
    touched: bool


class FormState(BaseModel):
    """Form state in semantic snapshot."""

    id: str
    name: str | None = None
    purpose: str | None = None
    fields: list[FormFieldState]
    is_valid: bool = Field(alias="isValid")
    submit_button: str | None = Field(None, alias="submitButton")
    is_dirty: bool = Field(alias="isDirty")

    model_config = {"populate_by_name": True}


class ModalState(BaseModel):
    """Modal/dialog state."""

    id: str
    title: str | None = None
    type: str  # 'dialog' | 'alert' | 'confirm' | 'prompt' | 'drawer' | 'popup'
    blocking: bool
    close_button: str | None = Field(None, alias="closeButton")
    primary_action: str | None = Field(None, alias="primaryAction")
    secondary_action: str | None = Field(None, alias="secondaryAction")

    model_config = {"populate_by_name": True}


class SemanticSnapshot(BaseModel):
    """Semantic snapshot of the current page state."""

    timestamp: int
    snapshot_id: str = Field(alias="snapshotId")
    page: PageContext
    elements: list[AIDiscoveredElement]
    forms: list[FormState]
    active_modals: list[ModalState] = Field(alias="activeModals")
    focused_element: str | None = Field(None, alias="focusedElement")
    summary: str
    element_counts: dict[str, int] = Field(alias="elementCounts")
    visibility_unmeasured: list[str] = Field(default_factory=list, alias="visibilityUnmeasured")
    """Ids whose visibility was not measured: unknown, not hidden."""

    model_config = {"populate_by_name": True}


# ============================================================================
# Semantic Diff Types
# ============================================================================


class ElementChange(BaseModel):
    """Element change (appeared/disappeared)."""

    element_id: str = Field(alias="elementId")
    description: str
    type: str
    semantic_type: str | None = Field(None, alias="semanticType")

    model_config = {"populate_by_name": True}


class ElementModification(BaseModel):
    """Element modification."""

    element_id: str = Field(alias="elementId")
    description: str
    property: str
    from_value: str = Field(alias="from")
    to_value: str = Field(alias="to")
    significant: bool
    unmeasured: Literal["pre", "post", "both"] | None = None
    """On a ``visible`` change: the side nothing measured, so it may not have happened."""

    model_config = {"populate_by_name": True}


class DiffChanges(BaseModel):
    """Changes in a semantic diff.

    A door answers at most ``maxModifications`` (20) entries in each list; the
    diff's ``*_total`` / ``*_truncated`` fields say how many there were.
    """

    appeared: list[ElementChange]
    disappeared: list[ElementChange]
    modified: list[ElementModification]


class PageChanges(BaseModel):
    """Page-level changes."""

    url_changed: bool = Field(alias="urlChanged")
    title_changed: bool = Field(alias="titleChanged")
    new_url: str | None = Field(None, alias="newUrl")
    new_title: str | None = Field(None, alias="newTitle")

    model_config = {"populate_by_name": True}


class TextChange(BaseModel):
    """A text content change between snapshots."""

    element_id: str = Field(alias="elementId")
    content_type: str = Field(alias="contentType")
    old_text: str = Field(alias="oldText")
    new_text: str = Field(alias="newText")
    change_type: Literal["modified", "added", "removed"] = Field(alias="changeType")

    model_config = {"populate_by_name": True}


class MetricChange(BaseModel):
    """A metric value change with numeric analysis."""

    element_id: str = Field(alias="elementId")
    label: str
    old_value: str = Field(alias="oldValue")
    new_value: str = Field(alias="newValue")
    numeric_delta: float | None = Field(None, alias="numericDelta")
    percent_change: float | None = Field(None, alias="percentChange")
    significant: bool

    model_config = {"populate_by_name": True}


class StatusChange(BaseModel):
    """A status change with direction analysis."""

    element_id: str = Field(alias="elementId")
    label: str
    old_status: str = Field(alias="oldStatus")
    new_status: str = Field(alias="newStatus")
    direction: Literal["improved", "degraded", "neutral"]

    model_config = {"populate_by_name": True}


class ContentChanges(BaseModel):
    """Content-specific changes detected between snapshots."""

    text_changes: list[TextChange] = Field(alias="textChanges")
    metric_changes: list[MetricChange] = Field(alias="metricChanges")
    status_changes: list[StatusChange] = Field(alias="statusChanges")
    summary: str

    model_config = {"populate_by_name": True}


class SemanticDiff(BaseModel):
    """Semantic diff between two snapshots."""

    summary: str
    from_snapshot_id: str = Field(alias="fromSnapshotId")
    to_snapshot_id: str = Field(alias="toSnapshotId")
    changes: DiffChanges
    # How many entries each `changes` list had before the door's
    # `maxModifications` cap, and whether the list was cut. `None` from a
    # server that predates the field.
    modified_total: int | None = Field(None, alias="modifiedTotal")
    modified_truncated: bool | None = Field(None, alias="modifiedTruncated")
    appeared_total: int | None = Field(None, alias="appearedTotal")
    appeared_truncated: bool | None = Field(None, alias="appearedTruncated")
    disappeared_total: int | None = Field(None, alias="disappearedTotal")
    disappeared_truncated: bool | None = Field(None, alias="disappearedTruncated")
    content_changes: ContentChanges | None = Field(None, alias="contentChanges")
    probable_trigger: str | None = Field(None, alias="probableTrigger")
    suggested_actions: list[str] | None = Field(None, alias="suggestedActions")
    page_changes: PageChanges | None = Field(None, alias="pageChanges")
    duration_ms: float = Field(alias="durationMs")
    timestamp: int

    model_config = {"populate_by_name": True}


# ============================================================================
# Error Context Types
# ============================================================================


class RecoverySuggestion(BaseModel):
    """Recovery suggestion for errors."""

    action: str
    command: str | None = None
    confidence: float
    priority: int


class NearestMatchInfo(BaseModel):
    """Information about the nearest match."""

    element: AIDiscoveredElement
    confidence: float
    why_not_selected: str = Field(alias="whyNotSelected")

    model_config = {"populate_by_name": True}


class SearchResultsInfo(BaseModel):
    """Search results information."""

    candidates_found: int = Field(alias="candidatesFound")
    nearest_match: NearestMatchInfo | None = Field(None, alias="nearestMatch")

    model_config = {"populate_by_name": True}


class ErrorPageContext(BaseModel):
    """Page context in error."""

    url: str
    title: str
    visible_elements: int = Field(alias="visibleElements")
    possible_blockers: list[str] = Field(alias="possibleBlockers")

    model_config = {"populate_by_name": True}


class AIErrorContext(BaseModel):
    """Rich error context for AI agents."""

    code: str
    message: str
    attempted_action: str = Field(alias="attemptedAction")
    search_criteria: SearchCriteria | None = Field(None, alias="searchCriteria")
    search_results: SearchResultsInfo = Field(alias="searchResults")
    page_context: ErrorPageContext = Field(alias="pageContext")
    suggestions: list[RecoverySuggestion]
    stack: str | None = None
    timestamp: int

    model_config = {"populate_by_name": True}


# ============================================================================
# Semantic Search Types
# ============================================================================


class SemanticSearchCriteria(BaseModel):
    """Criteria for semantic search using embeddings."""

    query: str
    threshold: float | None = Field(default=None, ge=0.0, le=1.0)
    limit: int | None = Field(default=None, ge=1)
    type: str | None = None
    role: str | None = None
    combine_with_text: bool | None = Field(default=None, alias="combineWithText")

    model_config = {"populate_by_name": True}


class SemanticSearchResult(BaseModel):
    """Result from semantic search."""

    element: AIDiscoveredElement
    similarity: float
    rank: int
    embedded_text: str = Field(alias="embeddedText")

    model_config = {"populate_by_name": True}


class EmbeddingProviderInfo(BaseModel):
    """Information about the embedding provider."""

    provider: str
    model: str
    dimension: int


class SemanticSearchResponse(BaseModel):
    """Response from semantic search operations."""

    results: list[SemanticSearchResult]
    best_match: SemanticSearchResult | None = Field(None, alias="bestMatch")
    scanned_count: int = Field(alias="scannedCount")
    duration_ms: float = Field(alias="durationMs")
    query: str
    provider_info: EmbeddingProviderInfo | None = Field(None, alias="providerInfo")
    timestamp: int

    model_config = {"populate_by_name": True}


# ============================================================================
# AI Find Response Types
# ============================================================================


class FormFieldAnalysis(BaseModel):
    """Form field analysis result."""

    id: str
    label: str
    type: str
    value: str
    valid: bool
    error: str | None = None
    required: bool
    placeholder: str | None = None


class FormAnalysis(BaseModel):
    """Form analysis result."""

    id: str
    name: str | None = None
    purpose: str | None = None
    fields: list[FormFieldAnalysis]
    is_valid: bool = Field(alias="isValid")
    submit_button: str | None = Field(None, alias="submitButton")
    cancel_button: str | None = Field(None, alias="cancelButton")

    model_config = {"populate_by_name": True}


class AIFindResponse(BaseModel):
    """Response from AI find operations."""

    elements: list[AIDiscoveredElement]
    summary: str
    forms: list[FormAnalysis] | None = None
    page_context: PageContext = Field(alias="pageContext")
    duration_ms: float = Field(alias="durationMs")
    timestamp: int

    model_config = {"populate_by_name": True}


# ============================================================================
# Parsed Action Types
# ============================================================================


class ParsedAction(BaseModel):
    """Parsed action from natural language."""

    action: Literal[
        "click",
        "type",
        "select",
        "check",
        "uncheck",
        "scroll",
        "wait",
        "assert",
        "hover",
        "unhover",
        "focus",
        "clear",
        "doubleClick",
        "rightClick",
        "middleClick",
    ]
    target_description: str = Field(alias="targetDescription")
    value: str | None = None
    modifiers: list[Literal["shift", "ctrl", "alt", "meta"]] | None = None
    scroll_direction: Literal["up", "down", "left", "right"] | None = Field(
        None, alias="scrollDirection"
    )
    wait_condition: str | None = Field(None, alias="waitCondition")
    assertion_type: AssertionType | None = Field(None, alias="assertionType")
    raw_instruction: str = Field(alias="rawInstruction")
    parse_confidence: float = Field(alias="parseConfidence")

    model_config = {"populate_by_name": True}


# ============================================================================
# AI Element Registration Options
# ============================================================================


class AIElementRegistrationOptions(BaseModel):
    """Extended element registration options with AI metadata."""

    aliases: list[str] | None = None
    description: str | None = None
    semantic_type: str | None = Field(None, alias="semanticType")
    purpose: str | None = None
    auto_generate_aliases: bool | None = Field(None, alias="autoGenerateAliases")

    model_config = {"populate_by_name": True}


# ============================================================================
# Intent Types
# ============================================================================


class IntentParameter(BaseModel):
    """Parameter definition for an intent."""

    name: str
    description: str
    type: Literal["string", "number", "boolean"]
    required: bool
    default_value: Any | None = Field(None, alias="defaultValue")
    examples: list[str] | None = None

    model_config = {"populate_by_name": True}


class Intent(BaseModel):
    """Intent definition."""

    id: str
    description: str
    examples: list[str]
    parameters: list[IntentParameter]
    actions: list[str]
    tags: list[str] | None = None
    priority: int | None = None
    strict_parameters: bool | None = Field(None, alias="strictParameters")

    model_config = {"populate_by_name": True}


class IntentMatch(BaseModel):
    """Result from intent resolution."""

    intent: Intent
    confidence: float
    extracted_params: dict[str, Any] = Field(alias="extractedParams")
    match_reasons: list[str] = Field(alias="matchReasons")
    query: str

    model_config = {"populate_by_name": True}


class IntentSearchResponse(BaseModel):
    """Response from intent search."""

    matches: list[IntentMatch]
    best_match: IntentMatch | None = Field(None, alias="bestMatch")
    duration_ms: float = Field(alias="durationMs")
    timestamp: int

    model_config = {"populate_by_name": True}


class ActionStepResult(BaseModel):
    """Status of a single action step in intent execution."""

    action: str
    resolved_action: str = Field(alias="resolvedAction")
    success: bool
    duration_ms: float = Field(alias="durationMs")
    error: str | None = None
    element_used: AIDiscoveredElement | None = Field(None, alias="elementUsed")
    confidence: float | None = None

    model_config = {"populate_by_name": True}


class IntentExecutionResult(BaseModel):
    """Result from executing an intent."""

    success: bool
    intent: Intent
    params: dict[str, Any]
    steps: list[ActionStepResult]
    duration_ms: float = Field(alias="durationMs")
    timestamp: int
    error: str | None = None
    failure_info: StructuredFailureInfo | None = Field(None, alias="failureInfo")
    failed_step_index: int | None = Field(None, alias="failedStepIndex")

    model_config = {"populate_by_name": True}

    def is_missing_parameters(self) -> bool:
        """Check if failure is due to missing parameters."""
        return self.error is not None and "Missing required parameters" in self.error

    def get_failed_step(self) -> ActionStepResult | None:
        """Get the step that failed, if any."""
        if self.failed_step_index is not None and self.failed_step_index < len(self.steps):
            return self.steps[self.failed_step_index]
        return None

    def get_completed_steps(self) -> list[ActionStepResult]:
        """Get all steps that completed successfully."""
        return [s for s in self.steps if s.success]

    def get_progress_summary(self) -> str:
        """Get a summary of execution progress."""
        completed = len(self.get_completed_steps())
        total = len(self.intent.actions)
        if self.success:
            return f"Completed all {total} steps"
        return f"Failed at step {completed + 1} of {total}"
