package com.example.service;

import com.example.model.Order;

/** Calls both overloads of OrderService.find. */
public class OverloadClient {

  private final OrderService service = new OrderService();

  public Order byId(long id) {
    return service.find(id);
  }

  public Order byIdAndCode(long id, String code) {
    return service.find(id, code);
  }
}
