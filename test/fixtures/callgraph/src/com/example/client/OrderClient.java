package com.example.client;

/** Feign client fixture: mirrors GET /orders/{id} on the server side. */
@FeignClient(name = "order-service", path = "/orders")
public interface OrderClient {

  @GetMapping("/{id}")
  String getOrder(@PathVariable("id") long id);
}
