package com.example.service;

import com.example.model.Order;

/** Calls Lombok getters/setters that have no member rows in the index. */
public class LombokCaller {

  public long apply(Order order) {
    order.setAmount(10);
    if (order.isActive()) {
      return order.getAmount();
    }
    return 0;
  }
}
