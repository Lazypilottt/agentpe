"""Makes sdk.json with the official AP2 Python SDK, to prove that this package reads its mandates.

Run with the SDK from github.com/google-agentic-commerce/AP2 (v0.2.0) on PYTHONPATH:
  PYTHONPATH=AP2/code/sdk/python python make.py > sdk.json
The keys are made here and thrown away. Only public keys are written.
"""

import hashlib
import json
from base64 import urlsafe_b64encode

from ap2.sdk.generated.open_payment_mandate import (
    AllowedPayees,
    AmountRange,
    OpenPaymentMandate,
)
from ap2.sdk.generated.payment_mandate import PaymentMandate
from ap2.sdk.generated.types.amount import Amount
from ap2.sdk.generated.types.merchant import Merchant
from ap2.sdk.generated.types.payment_instrument import PaymentInstrument
from ap2.sdk.mandate import MandateClient
from jwcrypto.jwk import JWK

user = JWK.generate(kty='EC', crv='P-256', kid='user-key')
agent = JWK.generate(kty='EC', crv='P-256', kid='agent-key')
grocer = Merchant(id='demo-grocer@agentpe', name='Demo Grocer', website='http://localhost:3000')


def digest(text: str) -> str:
    return urlsafe_b64encode(hashlib.sha256(text.encode()).digest()).rstrip(b'=').decode()


client = MandateClient()
opened = client.create(
    payloads=[
        OpenPaymentMandate(
            constraints=[
                AmountRange(currency='INR', max=50000),
                AllowedPayees(allowed=[grocer]),
            ],
            cnf={'jwk': json.loads(agent.export_public())},
        )
    ],
    issuer_key=user,
)
chain = client.present(
    holder_key=agent,
    mandate_token=opened,
    payloads=[
        PaymentMandate(
            transaction_id=digest('checkout'),
            payee=grocer,
            payment_amount=Amount(amount=32000, currency='INR'),
            payment_instrument=PaymentInstrument(id='blk_example', type='upi_reserve_pay'),
        )
    ],
    aud='demo-grocer@agentpe',
    nonce='chk_example',
)
print(
    json.dumps(
        {
            'user_key': json.loads(user.export_public()),
            'open': opened,
            'chain': chain,
            'transaction_id': digest('checkout'),
        },
        indent=2,
    )
)
