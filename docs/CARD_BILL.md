# 삼성카드 청구 기준 결제월 금액 (2026-12-11)

월별 지출과 결제 주기 카드의 금액을 **카드사 청구서(결제예정금액)** 에 맞춘다.
예전에는 승인 문자·승인 내역만 더해서, 이전 달 할부의 이번 회차분이 빠지고 새 할부는 원금 전체가 들어가고
마감일 즈음 승인이 엉뚱한 달에 들어가 실제 청구액과 크게 달랐다.

계산: `lib/card-bill.ts`, 화면용 묶음: `lib/finance-view.ts`(`cycleSummary`·`cycleGroups`·`cycleBasisNote`·`cycleHeading`),
결제 주기 날짜: `lib/billing-cycle.ts`(전월 9일 ~ 당월 8일 사용분을 당월 21일 결제). 회귀 테스트: `tests/card-bill.test.mjs`.

## 1. 결제월 금액 두 가지

| 상태 | 언제 | 금액 |
|---|---|---|
| 확정 | 그 결제월의 명세서 줄이 들어옴 | 명세서의 결제예정금액(`statement_total`) 그대로 |
| 예상 | 명세서가 아직 없음 | **정해진 돈 + 새 결제** |

- 정해진 돈(주기 첫날부터 보임):
  - 가장 최근 명세서의 할부 줄에서 남은 회차(`installment_no`·`installment_total`, 남은 원금 `remaining_principal` 또는 원금 `principal` 으로 회차 금액 계산)
  - 가장 최근 명세서에서 `recurring: true` 인 줄(통신비·구독 등 정기결제)
  - 최근 3개 명세서의 교통·수수료·조정 줄(`transit`·`fee`·`adjustment`) 평균
  - 그 뒤 승인 중 할부의 2회차 이후분
- 새 결제: 이 결제월에 처음 청구되는 승인(문자·피클AI 승인 내역). 할부는 개월 수로 나눈 1회차분만(남는 원은 1회차에 붙임).
- 정기결제 예상과 이름 앞 두 글자가 같고 금액이 10% 안인 새 결제가 들어오면 예상 줄을 빼고 실제 결제로 센다(두 번 세지 않음). 여러 줄이 겹치면 금액이 가장 가까운 것끼리 1:1 로 짝짓고, 입력 순서와 상관없음(차이가 같으면 줄 이름 → 줄 금액 → 새 결제 id → 새 결제 금액 순).
- 이미 명세서가 청구한 결제월의 승인은 다음 달 예상에서 다시 세지 않는다.
  단, 주기 마감 7일 안(전월 2일~8일 무렵) 승인인데 그 달 명세서에 같은 날·같은 금액 줄이 없으면 다음 결제월로 넘어간 것으로 보고 새 결제에 넣는다(매입이 늦은 결제).
- 화면 '(일시불 X · 할부 Y)' 는 X + Y = 합계. 할부 Y 는 이번 결제월에 청구되는 할부 회차분 합계다.
- 일별 합계·달력·그래프·카테고리·메모 검색은 예전처럼 승인 내역만 쓴다(명세서 줄은 넣지 않음).
- 같은 결제월 명세서를 다시 보내면 `statement_as_of` 가 가장 늦은 묶음만 쓴다. 결제예정금액과 상세 줄 합계가 다르면 '확정 · 명세서 (상세 합계 다름)' 로 표시하고 금액은 결제예정금액을 쓴다.

## 2. 피클AI 명세서 전송 형식

매달 9일(명세서가 나오는 날) 이후 한 번, 그 달 결제예정 명세서 전체를 보낸다. 결제일(21일) 전에 다시 받아 바뀌었으면 다시 보낸다.

- 경로·인증: 다른 수신과 같다. `POST /api/ingest`, `Authorization: Bearer <PICKLE_INGEST_TOKEN>`, v2 본문(`docs/INGEST_V2.md`).
- 실행: `run.dataset` = `transactions`, `run.source_system` = `samsungcard`. 명세서 한 번 보낼 때 실행 1건, `run_id` 는 새 UUID.
- 항목: 명세서의 **청구 줄 하나가 항목 하나**. `kind` = `transaction`.
  - `external_id`: 결제월과 줄을 가리키는 고정값(예: `stmt-2026-12-001`). 같은 달을 다시 보낼 때 같은 줄은 같은 값을 쓰면 그 행이 갱신된다.
  - `title`: 가맹점명(명세서에 적힌 그대로).
  - `event_date`: 원래 이용일(YYYY-MM-DD).
  - `amount`: **이번 달 청구 금액**(할부면 이번 회차분, 원금 아님). 원 단위 정수.
- `metadata` 필수:
  - 공통 수신 규칙: `environment` `production`, `is_synthetic` `false`, `source_system` `samsungcard`, `verification_source` `card_statement`, `source_record_id`(명세서 줄 고유값), `as_of`·`verified_at`(ISO 시각), `run_id`.
  - `amount_basis`: `statement_billed`
  - `billing_month`: 결제월 `YYYY-MM`(예: 12월 21일 결제분이면 `2026-12`)
  - `statement_as_of`: 명세서를 확인한 시각(ISO). 한 번 보낼 때 모든 줄이 같은 값.
  - `statement_total`: 그 달 결제예정금액(앱 첫 화면 금액). 모든 줄이 같은 값.
  - `line_type`: `lump`(일시불) · `installment`(할부) · `overseas`(해외) · `transit`(후불교통) · `fee`(할부 수수료·연회비 등) · `adjustment`(환율차·취소 정정 등, 음수 가능)
- 할부 줄 추가: `installment_no`(이번 회차), `installment_total`(전체 회차), `principal`(원금), `remaining_principal`(이번 회차 뒤 남은 원금, 알면).
- 정기결제 줄: `recurring: true`(매달 같은 곳에서 비슷한 금액이 나가는 통신비·구독료 등).
- 줄 금액의 합 = `statement_total` 이 되게 보낸다(수수료·교통도 각각 줄로).

예시(가짜 값):

<!-- example:card-statement -->
```json
{
  "version": 2,
  "run": {
    "run_id": "00000000-0000-4000-8000-000000000101",
    "dataset": "transactions",
    "source_system": "samsungcard",
    "source_as_of": "2026-12-09T09:00:00+09:00",
    "collected_at": "2026-12-09T09:10:00+09:00",
    "status": "success",
    "error_code": null
  },
  "items": [
    {
      "kind": "transaction",
      "external_id": "stmt-2026-12-001",
      "title": "합성가맹점A",
      "amount": 50000,
      "event_date": "2026-11-20",
      "metadata": {
        "environment": "production",
        "is_synthetic": false,
        "source_system": "samsungcard",
        "verification_source": "card_statement",
        "source_record_id": "stmt-2026-12-001",
        "as_of": "2026-12-09T09:00:00+09:00",
        "verified_at": "2026-12-09T09:05:00+09:00",
        "run_id": "00000000-0000-4000-8000-000000000101",
        "amount_basis": "statement_billed",
        "billing_month": "2026-12",
        "statement_as_of": "2026-12-09T09:00:00+09:00",
        "statement_total": 63000,
        "line_type": "lump"
      }
    },
    {
      "kind": "transaction",
      "external_id": "stmt-2026-12-002",
      "title": "합성할부가맹점A",
      "amount": 10000,
      "event_date": "2026-10-15",
      "metadata": {
        "environment": "production",
        "is_synthetic": false,
        "source_system": "samsungcard",
        "verification_source": "card_statement",
        "source_record_id": "stmt-2026-12-002",
        "as_of": "2026-12-09T09:00:00+09:00",
        "verified_at": "2026-12-09T09:05:00+09:00",
        "run_id": "00000000-0000-4000-8000-000000000101",
        "amount_basis": "statement_billed",
        "billing_month": "2026-12",
        "statement_as_of": "2026-12-09T09:00:00+09:00",
        "statement_total": 63000,
        "line_type": "installment",
        "installment_no": 2,
        "installment_total": 3,
        "principal": 30000,
        "remaining_principal": 10000
      }
    },
    {
      "kind": "transaction",
      "external_id": "stmt-2026-12-003",
      "title": "합성교통A",
      "amount": 3000,
      "event_date": "2026-11-30",
      "metadata": {
        "environment": "production",
        "is_synthetic": false,
        "source_system": "samsungcard",
        "verification_source": "card_statement",
        "source_record_id": "stmt-2026-12-003",
        "as_of": "2026-12-09T09:00:00+09:00",
        "verified_at": "2026-12-09T09:05:00+09:00",
        "run_id": "00000000-0000-4000-8000-000000000101",
        "amount_basis": "statement_billed",
        "billing_month": "2026-12",
        "statement_as_of": "2026-12-09T09:00:00+09:00",
        "statement_total": 63000,
        "line_type": "transit"
      }
    }
  ],
  "manifest": {"item_count": 3, "amount_total": 63000}
}
```

`tests/card-bill.test.mjs` 가 이 예시를 수신 검사(`parseIngestV2`)에 넣어 통과하는지, 확정액이 63,000 인지 확인한다.

## 3. 피클AI 에 전달할 안내문

> 삼성카드 결제예정 명세서를 매달 9일 이후 한 번 대시보드로 보내 주세요(결제일 전에 금액이 바뀌면 다시).
> 경로·토큰·v2 형식은 지금 카드 거래 보내는 것과 같고, 명세서의 청구 줄 하나를 거래 항목 하나로 보냅니다.
> 금액은 그 달 청구 금액(할부는 이번 회차분), 이용일은 원래 이용일, 그리고 metadata 에
> `verification_source: card_statement`, `amount_basis: statement_billed`, `billing_month`(결제월 YYYY-MM),
> `statement_as_of`(확인 시각), `statement_total`(결제예정금액), `line_type`(lump·installment·overseas·transit·fee·adjustment)을 넣어 주세요.
> 할부 줄은 `installment_no`·`installment_total`·`principal`·`remaining_principal`, 통신비·구독 같은 정기결제 줄은 `recurring: true` 도 넣어 주세요.
> 줄 금액 합이 결제예정금액과 같아야 합니다. 자세한 형식과 예시: 저장소 `docs/CARD_BILL.md` 2장.
> 지금 하던 매일 승인 내역 전송은 그대로 유지해 주세요(이번 달 새 결제는 승인 내역·카드 문자로 셉니다).

## 4. 한계

- 명세서가 한 번도 들어오지 않았으면 예전처럼 승인 내역만으로 계산한다(정해진 돈 0, 할부는 회차분만).
- 정해진 돈은 가장 최근 명세서 기준이라, 명세서 뒤 해지·중도 상환은 다음 명세서가 올 때까지 반영되지 않는다.
- 해외 결제의 환율 차이, 할부 수수료는 명세서가 오기 전까지는 최근 평균으로만 깐다.
