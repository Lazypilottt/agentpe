package dev.agentpe

import io.kotest.assertions.throwables.shouldThrow
import io.kotest.core.spec.style.FunSpec
import io.kotest.matchers.collections.shouldContainExactly
import io.kotest.matchers.shouldBe
import java.time.Duration

class StateMachineTest : FunSpec({
    test("a transaction can only make the listed changes") {
        val allowed = TxnStatus.entries.flatMap { a -> TxnStatus.entries.filter { TxnMachine.allows(a, it) }.map { a to it } }
        allowed shouldContainExactly listOf(
            TxnStatus.CREATED to TxnStatus.PENDING,
            TxnStatus.CREATED to TxnStatus.FAILED,
            TxnStatus.PENDING to TxnStatus.SUCCESS,
            TxnStatus.PENDING to TxnStatus.LATE_SUCCESS,
            TxnStatus.PENDING to TxnStatus.REVERSED,
        )
        shouldThrow<IllegalStateException> { TxnMachine.check(TxnStatus.SUCCESS, TxnStatus.REVERSED) }
    }

    test("a collect request ends once") {
        CollectStatus.entries.filter { CollectMachine.allows(CollectStatus.PENDING, it) }.size shouldBe 3
        CollectStatus.entries.drop(1).forEach { from -> CollectStatus.entries.none { CollectMachine.allows(from, it) } shouldBe true }
    }

    test("rupees use Indian grouping") {
        rupees(1_00) shouldBe "₹1"
        rupees(15_000_00) shouldBe "₹15,000"
        rupees(1_23_45_678_90) shouldBe "₹1,23,45,678.90"
    }
})

class PaymentsTest : SandboxSpec({
    fun balance(user: String) = s.people.user(user).availablePaise
    fun shop(id: String = GROCER_ID) = s.people.merchants().single { it.id == id }.availablePaise
    fun pay(amount: Long, to: String = GROCER, pin: String = "1111") = s.payments.pay(ADITYA, to, amount, pin, null, null)

    test("a payment moves money and leaves a full timeline") {
        val before = shop()
        val txn = pay(250_00)
        txn.status shouldBe "success"
        balance(ADITYA) shouldBe 49_750_00
        shop() shouldBe before + 250_00
        s.events.forTransaction(txn.id).map { it.type } shouldContainExactly
            listOf("transaction.created", "transaction.pending", "transaction.success")
        s.ledger.journals(txnId = txn.id).map { it.kind } shouldContainExactly listOf("pay.debit", "pay.credit")
    }

    test("upi.per_txn_cap: exactly the cap passes, one paisa more fails") {
        s.people.addUser("rich", "Rich Testuser", "0000000099", "9999", 3_00_000_00)
        val cap = s.rules.paise("upi.per_txn_cap")
        fun big(amount: Long) = s.payments.pay("usr_rich", GROCER, amount, "9999", null, null)
        big(cap).status shouldBe "success"
        big(cap + 1).failure?.ruleViolation shouldBe "upi.per_txn_cap"
    }

    test("not enough money fails without moving any") {
        val txn = pay(50_000_01)
        txn.status shouldBe "failed"
        txn.failure?.code shouldBe "insufficient_funds"
        balance(ADITYA) shouldBe 50_000_00
        s.ledger.journals(txnId = txn.id) shouldBe emptyList()
    }

    test("the payer's bank being down fails; the payee's bank being down reverses") {
        s.people.setBankUp("bank_banyan", false)
        pay(100_00).let { it.status to it.failure?.code } shouldBe ("failed" to "bank_unavailable")
        s.people.setBankUp("bank_banyan", true)
        s.people.setBankUp("bank_monsoon", false)
        pay(100_00).status shouldBe "reversed"
        balance(ADITYA) shouldBe 50_000_00
    }

    test("a held payment is pending, then succeeds late or is reversed") {
        s.clock.setFlags(s.clock.flags.copy(holdSettlement = true))
        val first = pay(100_00)
        val second = pay(200_00)
        first.status shouldBe "pending"
        balance(ADITYA) shouldBe 49_700_00
        s.shouldBalance()
        s.payments.finish(first.id, "success").status shouldBe "late_success"
        s.payments.finish(second.id, "reverse").status shouldBe "reversed"
        balance(ADITYA) shouldBe 49_900_00
        shouldThrow<ApiException> { s.payments.finish(first.id, "reverse") }.failure.code shouldBe "not_pending"
    }

    test("wrong PINs are refused and lock after five tries") {
        repeat(5) { shouldThrow<ApiException> { s.auth.signIn("aditya@agentpe", "0000") }.failure.code shouldBe "wrong_pin" }
        shouldThrow<ApiException> { s.auth.signIn("aditya@agentpe", "1111") }.failure.code shouldBe "pin_locked"
        s.scheduler.advanceTo(s.clock.now().plus(Duration.ofMinutes(16)))
        s.auth.signIn("aditya@agentpe", "1111").second shouldBe ADITYA
    }

    test("upi.collect.p2m_only: a person cannot send another person a collect request") {
        val refused = shouldThrow<ApiException> { s.payments.requestCollect("user", ADITYA_2, "aditya@agentpe", 100_00, null, null, 30) }
        refused.failure.ruleViolation shouldBe "upi.collect.p2m_only"
        s.payments.collectsFor(ADITYA).size shouldBe 0
    }

    test("a collect request is paid when approved, and expires if ignored") {
        fun ask(amount: Long) = s.payments.requestCollect("merchant", GROCER_ID, "aditya@agentpe", amount, "order-1", null, 30)
        val paid = ask(300_00)
        val declined = ask(100_00)
        val ignored = ask(100_00)
        s.payments.approveCollect(ADITYA, paid.id, "1111").status shouldBe "success"
        shouldThrow<ApiException> { s.payments.approveCollect(ADITYA, paid.id, "1111") }.failure.code shouldBe "not_pending"
        shouldThrow<ApiException> { s.payments.approveCollect(ADITYA_2, declined.id, "2222") }.status shouldBe 404
        s.payments.declineCollect(ADITYA, declined.id).status shouldBe "declined"
        s.scheduler.advanceTo(s.clock.now().plus(Duration.ofMinutes(31)))
        s.payments.collect(ignored.id).status shouldBe "expired"
        balance(ADITYA) shouldBe 49_700_00
    }

    test("refunds can be partial but never add up to more than the payment") {
        val txn = pay(100_00)
        s.payments.refund(GROCER_ID, txn.id, 60_00, null).status shouldBe "success"
        shouldThrow<ApiException> { s.payments.refund(GROCER_ID, txn.id, 40_01, null) }.failure.code shouldBe "refund_too_large"
        s.payments.refund(GROCER_ID, txn.id, null, null).amountPaise shouldBe 40_00
        balance(ADITYA) shouldBe 50_000_00
        s.payments.view(txn.id).refundedPaise shouldBe 100_00
        shouldThrow<ApiException> { s.payments.refund("mer_other-shop", txn.id, 1, null) }.status shouldBe 404
    }

    test("the ledger cannot be edited, and a journal that does not balance is refused") {
        pay(100_00)
        shouldThrow<Exception> { s.store.tx { exec("update ledger_entries set amount = 1 where id = 1") } }
        shouldThrow<Exception> { s.store.tx { exec("delete from ledger_journals") } }
        shouldThrow<Exception> {
            s.store.tx { exec("insert into ledger_entries (journal_id, account_id, bucket, amount) values (1, 'acc_aditya', 'available', 5)") }
        }
    }

    test("ledger verify notices a balance that was changed behind its back") {
        s.store.tx { exec("update accounts set available = available + 100 where id = 'acc_aditya'") }
        s.ledger.verify().balanced shouldBe false
        s.store.tx { exec("update accounts set available = available - 100 where id = 'acc_aditya'") }
    }
})
