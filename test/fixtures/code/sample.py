#!/usr/bin/env python3
"""Prices a receipt.

It's more than one line, with "quotes" in it.
"""
import re

RATE = 0.19  # tax


class Receipt:
    pattern = re.compile(r"^#\d+")

    def total(self, cents: int) -> str:
        text = f'{cents * (1 + RATE):.2f}'
        query = '''
        select it's
        '''
        match = None
        match cents:
            case 0:
                return "free"
        return text if match is None else query
