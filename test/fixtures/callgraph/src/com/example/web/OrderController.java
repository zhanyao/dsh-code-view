package com.example.web;

/** Server side of the fixture endpoint that OrderClient mirrors. */
@RestController
@RequestMapping("/orders")
public class OrderController {

  @GetMapping("/{id}")
  public String get(@PathVariable("id") long id) {
    return "order";
  }
}
