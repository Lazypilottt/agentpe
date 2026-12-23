<!-- Made from rules/ by `pnpm rules:docs`. Change the rules there, not here. -->

# Rules and sources

These are the 31 limits the switch enforces. Each one has its value, the sentence it comes from, and where that sentence was read. An error names the rule that stopped a payment, so you can look it up here.

- **Verified** means the value was checked against an NPCI or RBI document. 0 of 31 are.
- **Secondary** means it comes from notes or press that quote the document. 31 of 31 are. Check these before you rely on them.

AgentPe is an independent simulator, not affiliated with NPCI or any bank, and this page is not compliance advice.

## UPI AutoPay recurring mandates

### `autopay.afa_free_limit`

Largest recurring debit that needs no additional factor of authentication. **₹15,000** (secondary)

> All recurring transactions may be authorised without AFA up to ₹15,000/- per transaction. Transactions above this amount shall be subject to AFA.

- Applies to: execution
- Source: [upi-agent-conformance research notes, quoting RBI/DPSS/2026-27/396, Digital Payments - E-mandate Framework, 2026, 21 Apr 2026](https://github.com/NithishaVenkatesh/upi-agent-conformance/blob/main/research/01_razorpay_signals/india_rails_delegated_payments.md), read 2026-12-22
- To check against: [RBI/DPSS/2026-27/396, Digital Payments - E-mandate Framework, 2026, 21 Apr 2026](https://www.rbi.org.in/Scripts/BS_ViewMasDirections.aspx?id=13374), AFA thresholds (a)

### `autopay.afa_free_limit_special`

Largest recurring debit without additional authentication for insurance premiums, mutual fund subscriptions and credit card bills. **₹1,00,000** (secondary)

> Payment of insurance premiums, subscription to mutual funds, and credit card bill payments may be made without AFA up to ₹1,00,000/- per transaction.

- Applies to: execution, insurance, mutual funds, credit card bill
- Source: [upi-agent-conformance research notes, quoting RBI/DPSS/2026-27/396, Digital Payments - E-mandate Framework, 2026, 21 Apr 2026](https://github.com/NithishaVenkatesh/upi-agent-conformance/blob/main/research/01_razorpay_signals/india_rails_delegated_payments.md), read 2026-12-22
- To check against: [RBI/DPSS/2026-27/396, Digital Payments - E-mandate Framework, 2026, 21 Apr 2026](https://www.rbi.org.in/Scripts/BS_ViewMasDirections.aspx?id=13374), AFA thresholds (b)

### `autopay.payer_operations_require_pin`

Creating, pausing, resuming and revoking a mandate from the payer's side needs the PIN. **Yes** (secondary)

> All payer-initiated UPI Autopay operations, as per existing guidelines, shall require UPI PIN.

- Applies to: mandate
- Source: [upi-agent-conformance research notes, quoting NPCI/UPI/OC-223/2025-26, 7 Oct 2025](https://github.com/NithishaVenkatesh/upi-agent-conformance/blob/main/research/01_razorpay_signals/india_rails_delegated_payments.md), read 2026-12-22
- To check against: [NPCI/UPI/OC-223/2025-26, 7 Oct 2025](https://www.npci.org.in/uploads/UPI_OC_No_223_FY_2025_26_Enhancement_of_UPI_Autopay_88b38535cb.pdf), Payer-initiated operations
- Not settled: OQ-9 in the [open questions](open-questions.md)

### `autopay.pre_debit_notice`

The user is told about a recurring debit at least this long before it happens. **24 hours** (secondary)

> An issuer shall send a pre-transaction notification to the customer, at least 24 hours prior to the actual charge / debit.

- Applies to: execution
- Source: [upi-agent-conformance research notes, quoting RBI/DPSS/2026-27/396, Digital Payments - E-mandate Framework, 2026, 21 Apr 2026](https://github.com/NithishaVenkatesh/upi-agent-conformance/blob/main/research/01_razorpay_signals/india_rails_delegated_payments.md), read 2026-12-22
- To check against: [RBI/DPSS/2026-27/396, Digital Payments - E-mandate Framework, 2026, 21 Apr 2026](https://www.rbi.org.in/Scripts/BS_ViewMasDirections.aspx?id=13374), Para 6(a)

## UPI Reserve Pay (Single Block Multiple Debits)

### `reserve.block.max_amount`

Most one block can hold. **₹10,000** (secondary)

> The block created to be maximum of Rs.10,000 of block limit and up to 90 days.

- Applies to: block
- Source: [upi-agent-conformance research notes, quoting NPCI/UPI/OC-228/2025-26, 8 Oct 2025](https://github.com/NithishaVenkatesh/upi-agent-conformance/blob/main/research/01_razorpay_signals/india_rails_delegated_payments.md), read 2026-12-22
- To check against: [NPCI/UPI/OC-228/2025-26, 8 Oct 2025](https://www.npci.org.in/uploads/UPI_OC_No_228_FY_2025_26_Enhancement_in_UPI_Single_Block_Multiple_Debits_UPI_Reserve_Pay_a9095c181d.pdf), Issuer Banks §5

### `reserve.block.max_validity`

Longest a block can last. **90 days** (secondary)

> The block created to be maximum of Rs.10,000 of block limit and up to 90 days.

- Applies to: block
- Source: [upi-agent-conformance research notes, quoting NPCI/UPI/OC-228/2025-26, 8 Oct 2025](https://github.com/NithishaVenkatesh/upi-agent-conformance/blob/main/research/01_razorpay_signals/india_rails_delegated_payments.md), read 2026-12-22
- To check against: [NPCI/UPI/OC-228/2025-26, 8 Oct 2025](https://www.npci.org.in/uploads/UPI_OC_No_228_FY_2025_26_Enhancement_in_UPI_Single_Block_Multiple_Debits_UPI_Reserve_Pay_a9095c181d.pdf), Issuer Banks §5

### `reserve.block.one_active_per_merchant`

Active blocks one mobile number can hold for the same merchant. **1** (secondary)

> One mobile number (assumed as one customer) is allowed to create only one block at a time for the particular merchant.

- Applies to: block
- Source: [upi-agent-conformance research notes, quoting NPCI/UPI/OC-228/2025-26, 8 Oct 2025](https://github.com/NithishaVenkatesh/upi-agent-conformance/blob/main/research/01_razorpay_signals/india_rails_delegated_payments.md), read 2026-12-22
- To check against: [NPCI/UPI/OC-228/2025-26, 8 Oct 2025](https://www.npci.org.in/uploads/UPI_OC_No_228_FY_2025_26_Enhancement_in_UPI_Single_Block_Multiple_Debits_UPI_Reserve_Pay_a9095c181d.pdf), Issuer Banks §4

### `reserve.block.pin_at_creation`

The user approves a block once, with their PIN, when it is created. **Yes** (secondary)

> UPI PIN at block creation.

- Applies to: block
- Source: [BACP payment rails specification, summarising NPCI UPI Reserve Pay product page and UPI Consolidated Circular v1.0, 18 Sep 2026](https://github.com/bacp-dev/bacp/blob/main/docs/specification/payments/rails.md), read 2026-12-22
- To check against: [NPCI UPI Reserve Pay product page and UPI Consolidated Circular v1.0, 18 Sep 2026](https://www.npci.org.in/uploads/UPI_Consolidated_Circular_0641e910f7.pdf), Product page

### `reserve.block.p2m_only`

Blocks can be created only for merchants. **Yes** (secondary)

> The Single Block Multiple Debit mandates shall be only applicable for P2M category of transactions.

- Applies to: block
- Source: [upi-agent-conformance research notes, quoting NPCI/UPI/OC.No200/2024-25, 31 Jul 2024](https://github.com/NithishaVenkatesh/upi-agent-conformance/blob/main/research/01_razorpay_signals/india_rails_delegated_payments.md), read 2026-12-22
- To check against: [NPCI/UPI/OC.No200/2024-25, 31 Jul 2024](https://www.npci.org.in/uploads/UPI_OC_No_200_FY_24_25_Enablement_of_UPI_Mandate_feature_of_Single_Block_Multiple_Debits_f2f9bc9230.pdf), §(g)

### `reserve.block.user_revocable`

The user can see and revoke a block at any time. **Yes** (secondary)

> Customer shall also be provided with an option of revoking the mandate

- Applies to: block
- Source: [upi-agent-conformance research notes, quoting NPCI/UPI/OC.No200/2024-25, 31 Jul 2024](https://github.com/NithishaVenkatesh/upi-agent-conformance/blob/main/research/01_razorpay_signals/india_rails_delegated_payments.md), read 2026-12-22
- To check against: [NPCI/UPI/OC.No200/2024-25, 31 Jul 2024](https://www.npci.org.in/uploads/UPI_OC_No_200_FY_24_25_Enablement_of_UPI_Mandate_feature_of_Single_Block_Multiple_Debits_f2f9bc9230.pdf), §(e)
- Not settled: OQ-8 in the [open questions](open-questions.md)

### `reserve.block.release_unused`

Money still blocked goes back to the user when a block expires or is revoked. **Yes** (secondary)

> Unused money is released on expiry or cancellation.

- Applies to: block
- Source: [BACP payment rails specification, summarising NPCI UPI Reserve Pay product page and UPI Consolidated Circular v1.0, 18 Sep 2026](https://github.com/bacp-dev/bacp/blob/main/docs/specification/payments/rails.md), read 2026-12-22
- To check against: [NPCI UPI Reserve Pay product page and UPI Consolidated Circular v1.0, 18 Sep 2026](https://www.npci.org.in/uploads/UPI_Consolidated_Circular_0641e910f7.pdf), Paras 16.9 and 16.10, and product page

### `reserve.debit.no_pin`

Debits inside an approved block need no further PIN. **Yes** (secondary)

> All the necessary validation should be at the time of mandate creation only.

- Applies to: debit
- Source: [upi-agent-conformance research notes, quoting NPCI/UPI/OC.No200/2024-25, 31 Jul 2024](https://github.com/NithishaVenkatesh/upi-agent-conformance/blob/main/research/01_razorpay_signals/india_rails_delegated_payments.md), read 2026-12-22
- To check against: [NPCI/UPI/OC.No200/2024-25, 31 Jul 2024](https://www.npci.org.in/uploads/UPI_OC_No_200_FY_24_25_Enablement_of_UPI_Mandate_feature_of_Single_Block_Multiple_Debits_f2f9bc9230.pdf), §3

### `reserve.debit.within_remaining`

A debit cannot exceed what is left in the block. There is no separate per-debit cap. **Yes** (secondary)

> The current block limits (unutilised) are always checked before initiating a debit.

- Applies to: debit
- Source: [upi-agent-conformance research notes, quoting NPCI/UPI/OC-228/2025-26, 8 Oct 2025](https://github.com/NithishaVenkatesh/upi-agent-conformance/blob/main/research/01_razorpay_signals/india_rails_delegated_payments.md), read 2026-12-22
- To check against: [NPCI/UPI/OC-228/2025-26, 8 Oct 2025](https://www.npci.org.in/uploads/UPI_OC_No_228_FY_2025_26_Enhancement_in_UPI_Single_Block_Multiple_Debits_UPI_Reserve_Pay_a9095c181d.pdf), Acquiring entities §5(d)

### `reserve.debit.merchant_scoped`

Only the merchant the block was made for can be paid from it. **Yes** (secondary)

> One mobile number (assumed as one customer) is allowed to create only one block at a time for the particular merchant.

- Applies to: debit
- Source: [upi-agent-conformance research notes, quoting NPCI/UPI/OC-228/2025-26, 8 Oct 2025](https://github.com/NithishaVenkatesh/upi-agent-conformance/blob/main/research/01_razorpay_signals/india_rails_delegated_payments.md), read 2026-12-22
- To check against: [NPCI/UPI/OC-228/2025-26, 8 Oct 2025](https://www.npci.org.in/uploads/UPI_OC_No_228_FY_2025_26_Enhancement_in_UPI_Single_Block_Multiple_Debits_UPI_Reserve_Pay_a9095c181d.pdf), Issuer Banks §4

## UPI Circle delegated payments

### `circle.max_delegations`

Most active delegations one primary user can hold. **5** (secondary)

> A primary user can delegate to up to 5 secondary users and a secondary user can accept delegation from only one primary user

- Applies to: person, device, software, ai
- Source: [upi-agent-conformance research notes, quoting NPCI/UPI/OC No.201/2024-25, 13 Aug 2024](https://github.com/NithishaVenkatesh/upi-agent-conformance/blob/main/research/01_razorpay_signals/india_rails_delegated_payments.md), read 2026-12-22
- To check against: [NPCI/UPI/OC No.201/2024-25, 13 Aug 2024](https://www.npci.org.in/uploads/UPI_OC_No_201_FY_24_25_Introduction_of_UPI_Circle_Delegated_Payments_for_secondary_users_cf6799f126.pdf), §4
- Not settled: OQ-3 in the [open questions](open-questions.md)

### `circle.secondary.single_primary`

A secondary profile can hold an active delegation from only one primary user. **1** (secondary)

> A primary user can delegate to up to 5 secondary users and a secondary user can accept delegation from only one primary user

- Applies to: person, device, software, ai
- Source: [upi-agent-conformance research notes, quoting NPCI/UPI/OC No.201/2024-25, 13 Aug 2024](https://github.com/NithishaVenkatesh/upi-agent-conformance/blob/main/research/01_razorpay_signals/india_rails_delegated_payments.md), read 2026-12-22
- To check against: [NPCI/UPI/OC No.201/2024-25, 13 Aug 2024](https://www.npci.org.in/uploads/UPI_OC_No_201_FY_24_25_Introduction_of_UPI_Circle_Delegated_Payments_for_secondary_users_cf6799f126.pdf), §4

### `circle.full.per_txn_cap`

Per-transaction cap for a person holding full delegation. **₹5,000** (secondary)

> For full delegation, Members shall ensure a maximum monthly limit of ₹15,000/- per delegation and maximum per transaction limit of ₹5000

- Applies to: person, full
- Source: [upi-agent-conformance research notes, quoting NPCI/UPI/OC No.201/2024-25, 13 Aug 2024](https://github.com/NithishaVenkatesh/upi-agent-conformance/blob/main/research/01_razorpay_signals/india_rails_delegated_payments.md), read 2026-12-22
- To check against: [NPCI/UPI/OC No.201/2024-25, 13 Aug 2024](https://www.npci.org.in/uploads/UPI_OC_No_201_FY_24_25_Introduction_of_UPI_Circle_Delegated_Payments_for_secondary_users_cf6799f126.pdf), §7

### `circle.full.monthly_cap`

Monthly cap per delegation for a person holding full delegation. **₹15,000** (secondary)

> For full delegation, Members shall ensure a maximum monthly limit of ₹15,000/- per delegation and maximum per transaction limit of ₹5000

- Applies to: person, full
- Source: [upi-agent-conformance research notes, quoting NPCI/UPI/OC No.201/2024-25, 13 Aug 2024](https://github.com/NithishaVenkatesh/upi-agent-conformance/blob/main/research/01_razorpay_signals/india_rails_delegated_payments.md), read 2026-12-22
- To check against: [NPCI/UPI/OC No.201/2024-25, 13 Aug 2024](https://www.npci.org.in/uploads/UPI_OC_No_201_FY_24_25_Introduction_of_UPI_Circle_Delegated_Payments_for_secondary_users_cf6799f126.pdf), §7
- Not settled: OQ-1 in the [open questions](open-questions.md)

### `circle.software.per_txn_cap`

Per-transaction cap for device, software and AI profiles. **₹5,000** (secondary)

> Members shall ensure a maximum monthly limit of INR 15,000 per delegation and maximum per transaction limit of INR 5000 for IoT device app/software

- Applies to: device, software, ai, full
- Source: [upi-agent-conformance research notes, quoting NPCI/UPI/OC-201B/2025-26, 8 Oct 2025](https://github.com/NithishaVenkatesh/upi-agent-conformance/blob/main/research/01_razorpay_signals/india_rails_delegated_payments.md), read 2026-12-22
- To check against: [NPCI/UPI/OC-201B/2025-26, 8 Oct 2025](https://www.npci.org.in/uploads/UPI_OC_No_201_B_FY_2025_26_Addendum_to_NPCI_UPI_2024_25_OC_201_Introduction_of_Io_T_devices_software_on_UPI_Circle_09ec83c893.pdf), General §7

### `circle.software.monthly_cap`

Monthly cap per delegation for device, software and AI profiles. **₹15,000** (secondary)

> Members shall ensure a maximum monthly limit of INR 15,000 per delegation and maximum per transaction limit of INR 5000 for IoT device app/software

- Applies to: device, software, ai, full
- Source: [upi-agent-conformance research notes, quoting NPCI/UPI/OC-201B/2025-26, 8 Oct 2025](https://github.com/NithishaVenkatesh/upi-agent-conformance/blob/main/research/01_razorpay_signals/india_rails_delegated_payments.md), read 2026-12-22
- To check against: [NPCI/UPI/OC-201B/2025-26, 8 Oct 2025](https://www.npci.org.in/uploads/UPI_OC_No_201_B_FY_2025_26_Addendum_to_NPCI_UPI_2024_25_OC_201_Introduction_of_Io_T_devices_software_on_UPI_Circle_09ec83c893.pdf), General §7
- Not settled: OQ-1 in the [open questions](open-questions.md)

### `circle.cooling.period`

Length of the cooling period after a delegation is linked. **24 hours** (secondary)

> Members shall ensure that during the cooling period – first 24 hours, a daily transaction limit of ₹5000 shall be prescribed after successful linking of primary and their secondary user for both full and partial delegation

- Applies to: person, device, software, ai
- Source: [upi-agent-conformance research notes, quoting NPCI/UPI/OC No.201/2024-25, 13 Aug 2024](https://github.com/NithishaVenkatesh/upi-agent-conformance/blob/main/research/01_razorpay_signals/india_rails_delegated_payments.md), read 2026-12-22
- To check against: [NPCI/UPI/OC No.201/2024-25, 13 Aug 2024](https://www.npci.org.in/uploads/UPI_OC_No_201_FY_24_25_Introduction_of_UPI_Circle_Delegated_Payments_for_secondary_users_cf6799f126.pdf), §9

### `circle.cooling.cap`

Total a delegation can spend during its cooling period. **₹5,000** (secondary)

> Members shall ensure 24 hours cooling period with cumulative transaction limit of INR 5,000/-

- Applies to: person, device, software, ai
- Source: [upi-agent-conformance research notes, quoting NPCI/UPI/OC-201B/2025-26, 8 Oct 2025](https://github.com/NithishaVenkatesh/upi-agent-conformance/blob/main/research/01_razorpay_signals/india_rails_delegated_payments.md), read 2026-12-22
- To check against: [NPCI/UPI/OC-201B/2025-26, 8 Oct 2025](https://www.npci.org.in/uploads/UPI_OC_No_201_B_FY_2025_26_Addendum_to_NPCI_UPI_2024_25_OC_201_Introduction_of_Io_T_devices_software_on_UPI_Circle_09ec83c893.pdf), General §8
- Not settled: OQ-2 in the [open questions](open-questions.md)

### `circle.software.p2m_only`

Device, software and AI profiles can pay merchants only. **Yes** (secondary)

> Only domestic P2M transactions shall be permitted

- Applies to: device, software, ai
- Source: [upi-agent-conformance research notes, quoting NPCI/UPI/OC-201B/2025-26, 8 Oct 2025](https://github.com/NithishaVenkatesh/upi-agent-conformance/blob/main/research/01_razorpay_signals/india_rails_delegated_payments.md), read 2026-12-22
- To check against: [NPCI/UPI/OC-201B/2025-26, 8 Oct 2025](https://www.npci.org.in/uploads/UPI_OC_No_201_B_FY_2025_26_Addendum_to_NPCI_UPI_2024_25_OC_201_Introduction_of_Io_T_devices_software_on_UPI_Circle_09ec83c893.pdf), General §5
- Not settled: OQ-4 in the [open questions](open-questions.md)

### `circle.software.explicit_user_action`

Debits by device, software and AI profiles must start from an explicit user action. **Yes** (secondary)

> It may be noted that debit transactions using IoT shall be only initiated by explicit user action.

- Applies to: device, software, ai
- Source: [upi-agent-conformance research notes, quoting NPCI/UPI/OC-201B/2025-26, 8 Oct 2025](https://github.com/NithishaVenkatesh/upi-agent-conformance/blob/main/research/01_razorpay_signals/india_rails_delegated_payments.md), read 2026-12-22
- To check against: [NPCI/UPI/OC-201B/2025-26, 8 Oct 2025](https://www.npci.org.in/uploads/UPI_OC_No_201_B_FY_2025_26_Addendum_to_NPCI_UPI_2024_25_OC_201_Introduction_of_Io_T_devices_software_on_UPI_Circle_09ec83c893.pdf), Introduction
- Not settled: OQ-5 in the [open questions](open-questions.md)

### `circle.software.inactivity_revoke`

A device, software or AI delegation is revoked automatically after this long without use. **6 months** (secondary)

> shall auto-revoke the authorization for the IoT device app/ software if delegation is inactive for a period of 6 months or in case of any security concerns with the device such as device tampering etc.

- Applies to: device, software, ai
- Source: [upi-agent-conformance research notes, quoting NPCI/UPI/OC-201B/2025-26, 8 Oct 2025](https://github.com/NithishaVenkatesh/upi-agent-conformance/blob/main/research/01_razorpay_signals/india_rails_delegated_payments.md), read 2026-12-22
- To check against: [NPCI/UPI/OC-201B/2025-26, 8 Oct 2025](https://www.npci.org.in/uploads/UPI_OC_No_201_B_FY_2025_26_Addendum_to_NPCI_UPI_2024_25_OC_201_Introduction_of_Io_T_devices_software_on_UPI_Circle_09ec83c893.pdf), General §8
- Not settled: OQ-6 in the [open questions](open-questions.md)

### `circle.ai.closed_user_group`

AI profiles are open only to users in a closed user group. **Yes** (secondary)

> a UPI user can link and delegate payments to their IoTs Devices & Software profiles like Smart glasses, watch, TV, AI Profiles (initially for limited users in CUG), etc. under the 'Full Delegation' framework

- Applies to: ai
- Source: [upi-agent-conformance research notes, quoting NPCI/UPI/OC-201B/2025-26, 8 Oct 2025](https://github.com/NithishaVenkatesh/upi-agent-conformance/blob/main/research/01_razorpay_signals/india_rails_delegated_payments.md), read 2026-12-22
- To check against: [NPCI/UPI/OC-201B/2025-26, 8 Oct 2025](https://www.npci.org.in/uploads/UPI_OC_No_201_B_FY_2025_26_Addendum_to_NPCI_UPI_2024_25_OC_201_Introduction_of_Io_T_devices_software_on_UPI_Circle_09ec83c893.pdf), Introduction

### `circle.partial.primary_pin_each_request`

Under partial delegation the primary user completes every payment with their PIN. **Yes** (secondary)

> Partial Delegation – Primary user authorizes initiation of payment requests from secondary users, Primary user shall complete UPI transaction with UPI PIN

- Applies to: partial
- Source: [upi-agent-conformance research notes, quoting NPCI/UPI/OC No.201/2024-25, 13 Aug 2024](https://github.com/NithishaVenkatesh/upi-agent-conformance/blob/main/research/01_razorpay_signals/india_rails_delegated_payments.md), read 2026-12-22
- To check against: [NPCI/UPI/OC No.201/2024-25, 13 Aug 2024](https://www.npci.org.in/uploads/UPI_OC_No_201_FY_24_25_Introduction_of_UPI_Circle_Delegated_Payments_for_secondary_users_cf6799f126.pdf), Introduction

## Ordinary UPI payments

### `upi.per_txn_cap`

Most a single ordinary pay, collect or partial-delegation payment can move. **₹1,00,000** (secondary)

> At present, the transaction amount for UPI, covering both Person to Person (P2P) and Person to Merchant payments (P2M), is capped at ₹1 lakh except for specific use cases of P2M payments which have higher limits

- Applies to: pay, collect, circle partial
- Source: [upi-agent-conformance research notes, quoting RBI Statement on Developmental and Regulatory Policies, 9 Apr 2025](https://github.com/NithishaVenkatesh/upi-agent-conformance/blob/main/research/01_razorpay_signals/india_rails_delegated_payments.md), read 2026-12-22
- To check against: [RBI Statement on Developmental and Regulatory Policies, 9 Apr 2025](https://www.rbi.org.in/Scripts/BS_PressReleaseDisplay.aspx?prid=60178), Item 5
- Not settled: OQ-12 in the [open questions](open-questions.md)

## Reported agent registry (experimental)

Off by default. This part is experimental, modelled from press reports; not an NPCI specification.

### `registry.agent.registration_required`

An agent must be registered by a payment app before it can pay. **Yes** (secondary)

> The proposed protocol is being designed to create a trusted, common, interoperable infrastructure through which AI agents can be registered, verified, and authorised to transact across the UPI ecosystem without changing the underlying rails of the payments system.

- Applies to: agent
- Source: [upi-agent-conformance research notes, quoting Business Standard, 9 Jul 2026 (press report, no NPCI document exists)](https://github.com/NithishaVenkatesh/upi-agent-conformance/blob/main/research/01_razorpay_signals/india_rails_delegated_payments.md), read 2026-12-22
- To check against: [Business Standard, 9 Jul 2026 (press report, no NPCI document exists)](https://www.business-standard.com/finance/news/india-may-allow-agentic-ai-led-upi-transactions-under-new-npci-protocol-126070801343_1.html), Press report
- Not settled: OQ-11 in the [open questions](open-questions.md)

### `registry.debit.verify_each`

The agent's registration is checked on every debit. **Yes** (secondary)

> The proposed protocol is being designed to create a trusted, common, interoperable infrastructure through which AI agents can be registered, verified, and authorised to transact across the UPI ecosystem without changing the underlying rails of the payments system.

- Applies to: debit
- Source: [upi-agent-conformance research notes, quoting Business Standard, 9 Jul 2026 (press report, no NPCI document exists)](https://github.com/NithishaVenkatesh/upi-agent-conformance/blob/main/research/01_razorpay_signals/india_rails_delegated_payments.md), read 2026-12-22
- To check against: [Business Standard, 9 Jul 2026 (press report, no NPCI document exists)](https://www.business-standard.com/finance/news/india-may-allow-agentic-ai-led-upi-transactions-under-new-npci-protocol-126070801343_1.html), Press report
- Not settled: OQ-11 in the [open questions](open-questions.md)

### `registry.binding.required`

An agent can pay for a user only through a binding that user approved, within the limits the user set. **Yes** (secondary)

> The proposed protocol is being designed to create a trusted, common, interoperable infrastructure through which AI agents can be registered, verified, and authorised to transact across the UPI ecosystem without changing the underlying rails of the payments system.

- Applies to: binding
- Source: [upi-agent-conformance research notes, quoting Business Standard, 9 Jul 2026 (press report, no NPCI document exists)](https://github.com/NithishaVenkatesh/upi-agent-conformance/blob/main/research/01_razorpay_signals/india_rails_delegated_payments.md), read 2026-12-22
- To check against: [Business Standard, 9 Jul 2026 (press report, no NPCI document exists)](https://www.business-standard.com/finance/news/india-may-allow-agentic-ai-led-upi-transactions-under-new-npci-protocol-126070801343_1.html), Press report
- Not settled: OQ-11 in the [open questions](open-questions.md)
