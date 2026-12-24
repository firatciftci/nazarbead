package com.example.shop;

import java.util.List;

public final class Shop {
    static final class CartException extends IllegalStateException {
        CartException(String message, Throwable cause) {
            super(message, cause);
        }
    }

    static final class Cart {
        private final List<Integer> prices;

        Cart(List<Integer> prices) {
            this.prices = prices;
        }

        private int readPrice(int index) {
            return prices.get(index);
        }

        int readTotal(int count) {
            int total = 0;
            for (int index = 0; index < count; index++) {
                total += readPrice(index);
            }
            return total;
        }
    }

    static final class Checkout {
        private final Cart cart;

        Checkout(Cart cart) {
            this.cart = cart;
        }

        void pay(int count) {
            try {
                System.out.println(cart.readTotal(count));
            } catch (IndexOutOfBoundsException error) {
                throw new CartException("No item " + count, error);
            }
        }
    }

    public static void main(String[] arguments) {
        Checkout checkout = new Checkout(new Cart(List.of(1, 2)));
        for (int count = 1; count < 5; count++) {
            checkout.pay(count);
        }
    }
}
